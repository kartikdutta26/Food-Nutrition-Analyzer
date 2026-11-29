"""Authenticated Agentic AI adapter using the backend's MongoDB and USDA service."""

from __future__ import annotations

from contextlib import contextmanager
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from io import BytesIO
import json
import os
from pathlib import Path
import secrets
import tempfile
import threading
import time
from typing import Iterator

from fastapi import HTTPException
from gridfs import GridFSBucket
from PIL import Image, ImageOps, UnidentifiedImageError
from pymongo import ReturnDocument
from pymongo.database import Database
from pymongo.errors import DuplicateKeyError

from agentic_ai.adapters.backend_nutrition import normalize_backend_response
from agentic_ai.adapters.vision_handoff import (
    prepare_confirmation,
    recognition_fingerprint,
    to_m3_start_request,
    validate_recognition_result,
)
from agentic_ai.agents.food_agent import FoodUnderstandingAgent
from agentic_ai.agents.image_food_agent import ImageFoodRecognitionAgent
from agentic_ai.agents.recommendation_agent import NutritionRecommendationAgent
from agentic_ai.clients.ollama_client import OllamaClient
from agentic_ai.config import Settings as FoodSettings
from agentic_ai.errors import FoodUnderstandingError
from agentic_ai.nutrition_errors import USDAResponseError
from agentic_ai.orchestration.orchestrator import AgentOrchestrator
from agentic_ai.orchestration.state import SessionState
from agentic_ai.orchestration.tracing import emit, safe_error
from agentic_ai.orchestration_config import OrchestrationSettings
from agentic_ai.orchestration_errors import OrchestrationError
from agentic_ai.recommendation_errors import RecommendationError
from agentic_ai.schemas.nutrition import FoodCandidate, NutritionRecord, SearchResults
from agentic_ai.schemas.orchestration import ReplyRequest, RetryRequest, StartRequest
from agentic_ai.schemas.recommendation import (
    RecommendationContext,
    RecommendationResult,
    ExplicitTarget,
)
from agentic_ai.schemas.vision import ImageFoodRecognitionResult, ImageMealConfirmation
from agentic_ai.tools.image_input import ImageInputError
from agentic_ai.vision_errors import VisionContractError
from agentic_ai.vision_runtime_config import VisionRuntimeSettings
from agentic_ai.vision_runtime_errors import VisionRuntimeError

from app.schemas.agentic import (
    AgenticRecommendationRequest,
    AgenticWorkflowResponse,
    ImageConfirmationRequest,
)
from app.services.photos import open_owned_food_image
from app.services.profile import get_profile
from app.services.usda import lookup_usda_food_by_id, search_usda_foods


MAX_SESSION_LOCK_SECONDS = 600
MAX_AGENTIC_IMAGE_BYTES = 10 * 1024 * 1024
MAX_AGENTIC_IMAGE_PIXELS = 20_000_000
MAX_AGENTIC_WORKFLOWS_PER_USER = 20
MAX_AGENTIC_WORKFLOW_BYTES = 262_144
MAX_AGENTIC_WORKFLOW_STORE_BYTES = 4_194_304


class AgenticServiceError(Exception):
    def __init__(self, code: str, detail: str, status_code: int):
        self.code = code
        self.detail = detail
        self.status_code = status_code
        super().__init__(detail)


class MongoSessionStore:
    """Mongo-backed, owner-scoped session store with a short distributed lease.

    Session updates use a revision compare-and-swap. The lease prevents another
    worker from repeating expensive model/provider calls while an update is in
    flight; an abandoned lease expires, and every persisted record has a TTL.
    """

    def __init__(
        self,
        sessions,
        locks,
        settings: OrchestrationSettings,
        *,
        clock=time.time,
    ):
        self.sessions = sessions
        self.locks = locks
        self.settings = settings
        self.clock = clock
        self._lock = threading.RLock()

    @staticmethod
    def _utc_timestamp(seconds: float) -> datetime:
        return datetime.fromtimestamp(seconds, UTC)

    def _decode(self, document: dict) -> SessionState:
        try:
            state = SessionState.model_validate_json(document["state_json"])
        except (KeyError, ValueError, TypeError):
            raise OrchestrationError("unexpected_tool_error") from None
        if state.response.session_id != document.get("_id"):
            raise OrchestrationError("session_not_found")
        if state.owner != document.get("owner_id"):
            raise OrchestrationError("session_not_found")
        if state.response.revision != document.get("revision"):
            raise OrchestrationError("session_not_found")
        return state

    def _find(self, session_id: str, owner: str) -> dict:
        if not isinstance(session_id, str) or not 1 <= len(session_id) <= 100:
            raise OrchestrationError("session_not_found")
        document = self.sessions.find_one({
            "_id": session_id,
            "owner_id": owner,
            "expires_at": {"$gt": self._utc_timestamp(self.clock())},
        })
        if document is None:
            raise OrchestrationError("session_not_found")
        return document

    def _active_store_size(self) -> int:
        now = self._utc_timestamp(self.clock())
        total = 0
        for document in self.sessions.find({"expires_at": {"$gt": now}}):
            raw = document.get("state_json", "")
            total += len(raw.encode("utf-8")) + 1024
        return total

    def _encode(self, state: SessionState) -> tuple[str, int]:
        raw = state.model_dump_json()
        reserve = 0 if state.response.status in {
            "completed", "failed", "limit_reached",
        } else 1024
        charge = len(raw.encode("utf-8")) + reserve
        if charge > self.settings.max_session_bytes:
            raise OrchestrationError("session_memory_limit")
        return raw, charge

    def _document(self, state: SessionState, raw: str) -> dict:
        return {
            "_id": state.response.session_id,
            "owner_id": state.owner,
            "revision": state.response.revision,
            "expires_at": self._utc_timestamp(state.response.expires_at),
            "state_json": raw,
        }

    def create(self, state: SessionState) -> None:
        now = self._utc_timestamp(self.clock())
        owner_sessions = list(self.sessions.find({
            "owner_id": state.owner,
            "expires_at": {"$gt": now},
        }))
        if len(owner_sessions) >= self.settings.max_sessions:
            raise OrchestrationError("active_session_limit")
        raw, charge = self._encode(state)
        if self._active_store_size() + charge > self.settings.max_store_bytes:
            raise OrchestrationError("store_memory_limit")
        creation_token = secrets.token_urlsafe(24)
        document = self._document(state, raw)
        document["creation_token"] = creation_token
        try:
            self.sessions.insert_one(document)
            self.locks.insert_one({
                "_id": state.response.session_id,
                "owner_id": state.owner,
                "creation_token": creation_token,
                "revision": state.response.revision,
                "lease_token": None,
                "lease_expires_at": now,
                "expires_at": document["expires_at"],
            })
        except DuplicateKeyError:
            self.sessions.delete_one({
                "_id": state.response.session_id,
                "owner_id": state.owner,
                "creation_token": creation_token,
            })
            self.locks.delete_one({
                "_id": state.response.session_id,
                "owner_id": state.owner,
                "creation_token": creation_token,
            })
            raise OrchestrationError("session_id_collision") from None
        except Exception:
            self.sessions.delete_one({
                "_id": state.response.session_id,
                "owner_id": state.owner,
                "creation_token": creation_token,
            })
            self.locks.delete_one({
                "_id": state.response.session_id,
                "owner_id": state.owner,
                "creation_token": creation_token,
            })
            raise

    def get(self, session_id: str, owner: str):
        with self._lock:
            return self._decode(self._find(session_id, owner)).response

    @contextmanager
    def transaction(self, session_id: str, owner: str) -> Iterator[SessionState]:
        with self._lock:
            document = self._find(session_id, owner)
            state = self._decode(document)
            revision = state.response.revision
            token = secrets.token_urlsafe(24)
            now = self._utc_timestamp(self.clock())
            lease = self.locks.find_one_and_update(
                {
                    "_id": session_id,
                    "owner_id": owner,
                    "revision": revision,
                    "lease_expires_at": {"$lte": now},
                    "expires_at": {"$gt": now},
                },
                {"$set": {
                    "lease_token": token,
                    "lease_expires_at": now + timedelta(seconds=MAX_SESSION_LOCK_SECONDS),
                }},
                return_document=ReturnDocument.AFTER,
            )
            if lease is None:
                raise OrchestrationError("stale_revision")

            original = state.model_copy(deep=True)
            committed = False
            terminal_error = None
            try:
                yield state
                if self.clock() >= state.response.expires_at:
                    self.sessions.delete_one({"_id": session_id, "owner_id": owner})
                    self.locks.delete_one({"_id": session_id, "owner_id": owner})
                    raise OrchestrationError("session_not_found")
                try:
                    raw, charge = self._encode(state)
                    current_charge = len(document["state_json"].encode("utf-8")) + 1024
                    if self._active_store_size() - current_charge + charge > self.settings.max_store_bytes:
                        raise OrchestrationError("store_memory_limit")
                except OrchestrationError as error:
                    if error.code not in {"session_memory_limit", "store_memory_limit"}:
                        raise
                    state = self._terminal_limit_state(original, state, error.code)
                    raw, _ = self._encode(state)
                    terminal_error = error.code
                result = self.sessions.replace_one(
                    {
                        "_id": session_id,
                        "owner_id": owner,
                        "revision": revision,
                        "expires_at": {"$gt": self._utc_timestamp(self.clock())},
                    },
                    self._document(state, raw),
                )
                if result.matched_count != 1:
                    raise OrchestrationError("stale_revision")
                committed = True
                if terminal_error is not None:
                    raise OrchestrationError(terminal_error)
            finally:
                if not committed:
                    state = original
                self.locks.update_one(
                    {"_id": session_id, "owner_id": owner, "lease_token": token},
                    {"$set": {
                        "revision": state.response.revision if committed else revision,
                        "lease_token": None,
                        "lease_expires_at": self._utc_timestamp(self.clock()),
                    }},
                )

    def _terminal_limit_state(
        self,
        original: SessionState,
        updated: SessionState,
        error_code: str,
    ) -> SessionState:
        terminal = original.model_copy(deep=True)
        terminal.response.usage = updated.response.usage
        terminal.response.revision = updated.response.revision
        terminal.request_ids = list(updated.request_ids)
        terminal.response.status = "limit_reached"
        terminal.response.error = safe_error(error_code)
        for item in terminal.items:
            item.records, item.search = {}, None
        terminal.response.trace = terminal.response.trace[:self.settings.max_trace_events - 1]
        emit(terminal, self.settings, "session", "limit_reached", reason_code=error_code)
        return terminal

    def close(self, session_id: str, owner: str) -> None:
        with self._lock:
            self._find(session_id, owner)
            self.sessions.delete_one({"_id": session_id, "owner_id": owner})
            self.locks.delete_one({"_id": session_id, "owner_id": owner})


class BackendUSDAProvider:
    """Agentic provider backed by the existing backend USDA client/service."""

    def __init__(self, attempt_observer=None):
        self.attempt_observer = attempt_observer

    def search(self, query: str) -> SearchResults:
        if self.attempt_observer is not None:
            self.attempt_observer()
        try:
            matches = search_usda_foods(query, result_limit=25)
        except HTTPException as error:
            raise USDAResponseError("The existing backend USDA search could not complete.") from None
        candidates = [
            FoodCandidate(
                fdc_id=item.fdc_id,
                description=item.name,
                data_type=item.category or "USDA FoodData Central",
            )
            for item in matches
        ]
        # The backend requests one page of 25. Treat a full page as truncated so
        # M2 asks the user to refine rather than silently choosing among unknowns.
        exhaustive = len(matches) < 25
        return SearchResults(
            candidates=candidates,
            exhaustive=exhaustive,
            scope=f"existing backend USDA search: at most 25 records ({len(matches)} returned)",
        )

    def get(self, fdc_id: int) -> NutritionRecord:
        if self.attempt_observer is not None:
            self.attempt_observer()
        try:
            response = lookup_usda_food_by_id(fdc_id)
        except HTTPException:
            raise USDAResponseError("The existing backend USDA record lookup could not complete.") from None
        try:
            return normalize_backend_response(response.model_dump(mode="json"))
        except Exception:
            raise USDAResponseError("The existing backend returned invalid USDA nutrition evidence.") from None


class AgenticService:
    def __init__(self, database: Database, bucket: GridFSBucket, *, config=None):
        self.database = database
        self.bucket = bucket
        self.enabled = _is_enabled()
        self.workflow_collection = database["agentic_workflows"]
        self.session_collection = database["agentic_sessions"]
        self.lock_collection = database["agentic_session_locks"]
        try:
            self.orchestration_settings = OrchestrationSettings.from_environment()
            raw_ollama_url = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434")
            self.vision_settings = VisionRuntimeSettings(
                base_url=raw_ollama_url,
                timeout_seconds=_positive_setting("OLLAMA_TIMEOUT_SECONDS", 120, 180),
            )
            self.food_settings = FoodSettings(
                base_url=self.vision_settings.base_url,
                model=os.getenv("OLLAMA_MODEL", "qwen3:4b-instruct"),
                timeout_seconds=float(self.vision_settings.timeout_seconds),
                validation_attempts=_positive_setting("FOOD_VALIDATION_ATTEMPTS", 2, 3),
                max_input_chars=_positive_setting("FOOD_MAX_INPUT_CHARS", 4000, 12000),
            )
            self.total_timeout_seconds = _positive_setting(
                "NUTRIAI_AGENTIC_TIMEOUT_SECONDS", 360, 600,
            )
        except Exception:
            raise AgenticServiceError(
                "invalid_configuration",
                "Agentic AI configuration is invalid. Check the documented local Ollama settings.",
                503,
            ) from None

        store = MongoSessionStore(
            self.session_collection,
            self.lock_collection,
            self.orchestration_settings,
        )

        def food_factory(observer):
            return FoodUnderstandingAgent(
                self.food_settings,
                OllamaClient(self.food_settings, attempt_observer=observer),
            )

        def provider_factory(mode, observer):
            if mode != "live":
                raise USDAResponseError("Agentic AI requires the live backend USDA source.")
            return BackendUSDAProvider(observer)

        self.orchestrator = AgentOrchestrator(
            self.orchestration_settings,
            store=store,
            food_factory=food_factory,
            provider_factory=provider_factory,
        )
        self.vision_agent = ImageFoodRecognitionAgent(settings=self.vision_settings)
        self.recommendation_agent = NutritionRecommendationAgent()

    def require_enabled(self, *, require_usda=False) -> None:
        if not self.enabled:
            raise AgenticServiceError(
                "feature_disabled",
                "Agentic AI is disabled. Set NUTRIAI_AGENTIC_ENABLED=true to enable these endpoints.",
                503,
            )
        if require_usda and not os.getenv("USDA_API_KEY", "").strip():
            raise AgenticServiceError(
                "usda_credentials_missing",
                "USDA nutrition analysis is not configured on the backend.",
                503,
            )

    def recognize_photo(self, photo_id: str, owner: str) -> AgenticWorkflowResponse:
        self.require_enabled()
        document, grid_out = open_owned_food_image(
            self.database, self.bucket, owner, photo_id,
        )
        if document.get("size_bytes", 0) > MAX_AGENTIC_IMAGE_BYTES:
            grid_out.close()
            raise HTTPException(
                status_code=413,
                detail="This image exceeds the Agentic AI 10 MB processing limit.",
            )

        suffix = Path(document["filename"]).suffix.lower()
        temporary_path = None
        try:
            content = bytearray()
            while True:
                chunk = grid_out.read(64 * 1024)
                if not chunk:
                    break
                content.extend(chunk)
                if len(content) > MAX_AGENTIC_IMAGE_BYTES:
                    raise HTTPException(status_code=413, detail="Image input exceeds the processing limit.")
            safe_content, suffix = self._vision_image_bytes(bytes(content), suffix)
            with tempfile.NamedTemporaryFile(
                mode="wb", suffix=suffix, prefix="nutriai-agentic-", delete=False,
            ) as temporary:
                temporary.write(safe_content)
                temporary_path = temporary.name
            recognition = validate_recognition_result(
                self.vision_agent.analyze(temporary_path),
            )
        except HTTPException:
            raise
        except ImageInputError as error:
            raise _image_input_http_error(error) from None
        except VisionRuntimeError:
            raise
        finally:
            grid_out.close()
            if temporary_path is not None:
                try:
                    Path(temporary_path).unlink(missing_ok=True)
                except OSError:
                    pass

        workflow_id = secrets.token_urlsafe(32)
        now = datetime.now(UTC)
        expires_at = now + timedelta(seconds=self.orchestration_settings.ttl_seconds)
        recognition_json = recognition.model_dump_json()
        if len(recognition_json.encode("utf-8")) > MAX_AGENTIC_WORKFLOW_BYTES:
            raise AgenticServiceError("workflow_size", "Recognition output exceeded its size limit.", 502)
        self._enforce_workflow_capacity(owner, len(recognition_json.encode("utf-8")))
        self.workflow_collection.insert_one({
            "_id": workflow_id,
            "owner_id": owner,
            "phase": "awaiting_confirmation",
            "created_at": now,
            "expires_at": expires_at,
            "photo_id": photo_id,
            "recognition_json": recognition_json,
            "recognition_sha256": recognition_fingerprint(recognition),
            "handoff_json": None,
            "session_id": None,
        })
        return self._workflow_response(self._owned_workflow(workflow_id, owner))

    @staticmethod
    def _vision_image_bytes(content: bytes, suffix: str) -> tuple[bytes, str]:
        # The authenticated upload pipeline already validates and strips metadata
        # from JPEG/PNG. Preserve those exact bytes so M5.2 can hash and preprocess
        # the stored object itself. Convert only WEBP, which M5.2 does not accept.
        if suffix in {".jpg", ".jpeg", ".png"}:
            return content, suffix
        if suffix != ".webp":
            raise HTTPException(status_code=415, detail="Use a JPEG or PNG image for AI recognition.")
        try:
            with Image.open(BytesIO(content)) as image:
                if image.format != "WEBP":
                    raise HTTPException(status_code=415, detail="The stored image format does not match its filename.")
                if getattr(image, "n_frames", 1) != 1:
                    raise HTTPException(status_code=415, detail="Animated images are not supported for recognition.")
                if image.width <= 0 or image.height <= 0 or image.width * image.height > MAX_AGENTIC_IMAGE_PIXELS:
                    raise HTTPException(status_code=422, detail="Image dimensions exceed the Agentic AI processing limit.")
                image.load()
                normalized = ImageOps.exif_transpose(image)
                normalized.info.clear()
                if image.format == "JPEG":
                    normalized = normalized.convert("RGB")
                    output_format, output_suffix = "JPEG", ".jpg"
                else:
                    normalized = normalized.convert("RGBA" if "A" in normalized.getbands() else "RGB")
                    output_format, output_suffix = "PNG", ".png"
                output = BytesIO()
                save_options = {"quality": 90, "optimize": True} if output_format == "JPEG" else {"optimize": True}
                normalized.save(output, format=output_format, **save_options)
                result = output.getvalue()
        except HTTPException:
            raise
        except (UnidentifiedImageError, OSError, ValueError):
            raise HTTPException(status_code=415, detail="The stored food image could not be decoded safely.") from None
        if len(result) > MAX_AGENTIC_IMAGE_BYTES:
            raise HTTPException(status_code=413, detail="Processed image exceeds the Agentic AI byte limit.")
        return result, output_suffix

    def confirm(self, workflow_id: str, owner: str, request: ImageConfirmationRequest):
        self.require_enabled(require_usda=True)
        document = self._owned_workflow(workflow_id, owner)
        if document["phase"] != "awaiting_confirmation":
            raise AgenticServiceError(
                "confirmation_consumed",
                "This image workflow has already attempted confirmation.",
                409,
            )
        recognition = ImageFoodRecognitionResult.model_validate_json(document["recognition_json"])
        confirmation = ImageMealConfirmation.model_validate_json(json.dumps({
            "expected_result_id": recognition.result_id,
            "expected_revision": recognition.revision,
            "expected_image_sha256": recognition.image.original_sha256,
            "expected_result_sha256": document["recognition_sha256"],
            **request.model_dump(mode="json"),
        }))
        handoff = prepare_confirmation(recognition, confirmation)
        start_request = to_m3_start_request(handoff, provider="live")
        handoff_json = handoff.model_dump_json()
        if len(handoff_json.encode("utf-8")) > MAX_AGENTIC_WORKFLOW_BYTES:
            raise AgenticServiceError("workflow_size", "Confirmation exceeded its size limit.", 422)

        transitioned = self.workflow_collection.find_one_and_update(
            {
                "_id": workflow_id,
                "owner_id": owner,
                "phase": "awaiting_confirmation",
                "expires_at": {"$gt": datetime.now(UTC)},
            },
            {"$set": {"phase": "starting", "handoff_json": handoff_json}},
            return_document=ReturnDocument.AFTER,
        )
        if transitioned is None:
            self._owned_workflow(workflow_id, owner)
            raise AgenticServiceError(
                "confirmation_consumed",
                "This image workflow has already attempted confirmation.",
                409,
            )

        try:
            session = self.orchestrator.start(start_request, owner=owner)
        except Exception:
            self.workflow_collection.update_one(
                {"_id": workflow_id, "owner_id": owner, "phase": "starting"},
                {"$set": {"phase": "start_failed"}},
            )
            raise
        self.workflow_collection.update_one(
            {"_id": workflow_id, "owner_id": owner, "phase": "starting"},
            {"$set": {"phase": "session_started", "session_id": session.session_id}},
        )
        return self._workflow_response(self._owned_workflow(workflow_id, owner), session=session)

    def get_workflow(self, workflow_id: str, owner: str):
        document = self._owned_workflow(workflow_id, owner)
        session = None
        if document.get("session_id"):
            session = self.orchestrator.get(document["session_id"], owner=owner)
        return self._workflow_response(document, session=session)

    def respond(self, workflow_id: str, owner: str, reply: ReplyRequest):
        document = self._session_workflow(workflow_id, owner)
        session = self.orchestrator.respond(document["session_id"], reply, owner=owner)
        return self._workflow_response(document, session=session)

    def retry(self, workflow_id: str, owner: str, retry_request: RetryRequest):
        document = self._session_workflow(workflow_id, owner)
        session = self.orchestrator.retry(document["session_id"], retry_request, owner=owner)
        return self._workflow_response(document, session=session)

    def recommend(
        self,
        workflow_id: str,
        owner: str,
        request: AgenticRecommendationRequest,
    ):
        document = self._session_workflow(workflow_id, owner)
        session = self.orchestrator.get(document["session_id"], owner=owner)
        profile = get_profile(self.database, owner)
        context_values: list[str] = list(profile.dietary_preferences)
        if profile.goal:
            context_values.append(f"User goal: {profile.goal}")
        context = RecommendationContext(preferences=tuple(context_values[:30]))
        recommendation = self.recommendation_agent.recommend_session(
            session,
            context=context,
            expected_revision=request.expected_revision,
        )
        return self._workflow_response(
            document,
            session=session,
            recommendations=recommendation,
        )

    def _workflow_response(self, document: dict, *, session=None, recommendations=None):
        recognition = ImageFoodRecognitionResult.model_validate_json(document["recognition_json"])
        if document.get("session_id") and session is None:
            session = self.orchestrator.get(document["session_id"], owner=document["owner_id"])
        return AgenticWorkflowResponse(
            workflow_id=document["_id"],
            phase=document["phase"],
            expires_at=document["expires_at"],
            recognition_sha256=document["recognition_sha256"],
            recognition=recognition,
            session=session,
            recommendations=recommendations,
        )

    def _owned_workflow(self, workflow_id: str, owner: str) -> dict:
        if not isinstance(workflow_id, str) or not 32 <= len(workflow_id) <= 64:
            raise AgenticServiceError("workflow_not_found", "Image workflow not found.", 404)
        document = self.workflow_collection.find_one({
            "_id": workflow_id,
            "owner_id": owner,
            "expires_at": {"$gt": datetime.now(UTC)},
        })
        if document is None:
            raise AgenticServiceError("workflow_not_found", "Image workflow not found.", 404)
        return document

    def _session_workflow(self, workflow_id: str, owner: str) -> dict:
        document = self._owned_workflow(workflow_id, owner)
        if document["phase"] != "session_started" or not document.get("session_id"):
            raise AgenticServiceError(
                "session_not_started",
                "Confirm the recognized foods before continuing nutrition analysis.",
                409,
            )
        return document

    def _enforce_workflow_capacity(self, owner: str, new_size: int) -> None:
        now = datetime.now(UTC)
        documents = list(self.workflow_collection.find({"expires_at": {"$gt": now}}))
        owned = [document for document in documents if document.get("owner_id") == owner]
        if len(owned) >= MAX_AGENTIC_WORKFLOWS_PER_USER:
            raise AgenticServiceError("workflow_limit", "Too many active image workflows.", 429)
        total_size = sum(
            len((document.get("recognition_json") or "").encode("utf-8"))
            + len((document.get("handoff_json") or "").encode("utf-8"))
            for document in documents
        )
        if total_size + new_size > MAX_AGENTIC_WORKFLOW_STORE_BYTES:
            raise AgenticServiceError("workflow_limit", "Image workflow capacity is full.", 429)


def _positive_setting(name: str, default: int, maximum: int) -> int:
    raw = os.getenv(name, "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        raise ValueError(f"{name} must be a positive integer") from None
    if value <= 0 or value > maximum:
        raise ValueError(f"{name} must be between 1 and {maximum}")
    return value


def _is_enabled() -> bool:
    raw = os.getenv("NUTRIAI_AGENTIC_ENABLED", "false").strip().casefold()
    if raw not in {"true", "false", "1", "0", "yes", "no"}:
        raise AgenticServiceError(
            "invalid_configuration",
            "NUTRIAI_AGENTIC_ENABLED must be true or false.",
            503,
        )
    return raw in {"true", "1", "yes"}


def _image_input_http_error(error: ImageInputError) -> HTTPException:
    if error.code in {"input_size_limit", "output_size_limit"}:
        return HTTPException(status_code=413, detail="The image exceeds the AI processing size limit.")
    if error.code == "unsupported_format":
        return HTTPException(status_code=415, detail="Use a JPEG or PNG image for AI recognition.")
    if error.code == "pixel_limit":
        return HTTPException(status_code=422, detail="Image dimensions exceed the AI processing limit.")
    return HTTPException(status_code=422, detail="The image could not be processed safely.")
