from io import BytesIO
from pathlib import Path
from decimal import Decimal
import time

from fastapi.testclient import TestClient
from PIL import Image

from agentic_ai.schemas.food import FoodItem, FoodUnderstandingResult
from agentic_ai.schemas.vision import (
    CandidateFoodGroup,
    ImageFoodRecognitionResult,
    required_confirmation_questions,
)
from agentic_ai.vision_runtime_errors import VisionRuntimeError

from app.api.agentic import get_agentic_service
from app.auth import AuthenticatedUser, get_current_user
from app.services.agentic import AgenticService, BackendUSDAProvider, MongoSessionStore
from app.services.usda import USDA_DATA_SOURCE
from tests.conftest import TEST_USER_ID


OTHER_USER_ID = "22222222-2222-4222-8222-222222222222"


def _png_bytes():
    output = BytesIO()
    with Image.new("RGB", (12, 12), (120, 80, 30)) as image:
        image.save(output, format="PNG")
    return output.getvalue()


def _recognition(*, labels=("banana",)):
    ambiguous = len(labels) > 1
    group_reasons = ["identity_unconfirmed"]
    reasons = ["identity_unconfirmed"]
    if ambiguous:
        group_reasons.append("ambiguous_identity")
        reasons.append("ambiguous_identity")
    group = CandidateFoodGroup.model_validate({
        "group_id": "group-a",
        "location": "center",
        "candidates": tuple(
            {"candidate_id": f"candidate-{index}", "rank": index, "label": label}
            for index, label in enumerate(labels, 1)
        ),
        "uncertainty_reasons": tuple(group_reasons),
    })
    groups = (group,)
    status = "uncertain" if ambiguous else "needs_confirmation"
    return ImageFoodRecognitionResult.model_validate({
        "schema_version": "1.0",
        "result_id": "recognition-a",
        "revision": 1,
        "status": status,
        "image": {
            "image_id": "stored-photo-a",
            "original_sha256": "a" * 64,
            "media_type": "image/png",
            "byte_size": 200,
            "width": 12,
            "height": 12,
        },
        "preprocessing": {
            "processed_sha256": "b" * 64,
            "media_type": "image/png",
            "width": 12,
            "height": 12,
            "original_exif_orientation": 1,
            "metadata_removed": True,
        },
        "model_provenance": {
            "provider": "ollama_local",
            "model_tag": "qwen3-vl:2b",
            "model_digest": "sha256:" + "c" * 64,
            "ollama_version": "0.40.16",
            "prompt_version": "vision-food-v1",
            "declared_at": "2026-11-11T12:00:00Z",
            "inference": {"temperature": 0, "num_ctx": 4096, "num_predict": 1024},
        },
        "groups": (group,),
        "uncertainty_reasons": tuple(reasons),
        "questions": tuple(
            question.model_dump(mode="json")
            for question in required_confirmation_questions(groups, status)
        ),
    })


class FakeVisionAgent:
    def __init__(self, recognition=None, error=None):
        self.recognition = recognition or _recognition()
        self.error = error
        self.called_path = None

    def analyze(self, path):
        self.called_path = path
        assert Path(path).is_file()
        assert Path(path).read_bytes()
        if self.error:
            raise self.error
        return self.recognition


def _upload_photo(client: TestClient):
    return client.post(
        "/api/photos",
        files={"file": ("meal.png", _png_bytes(), "image/png")},
    ).json()


def _service(authenticated_client, database, *, vision=None):
    service = AgenticService(database, authenticated_client.app.state.photo_bucket)
    service.vision_agent = vision or FakeVisionAgent()
    authenticated_client.app.state.agentic_service = service
    return service


def _meal_confirmation(workflow):
    recognition = workflow["recognition"]
    group = recognition["groups"][0]
    label = group["candidates"][0]["label"]
    text = f"100 g {label}"
    start = text.index(label)
    return {
        "user_confirmed": True,
        "confirmed_meal_text": text,
        "acknowledged_question_ids": [item["question_id"] for item in recognition["questions"]],
        "decisions": [{
            "group_id": group["group_id"],
            "action": "accept_candidate",
            "candidate_id": group["candidates"][0]["candidate_id"],
            "text_span": {"start": start, "end": start + len(label)},
        }],
    }


def _configure_nutrition(monkeypatch, service, *, text="100 g banana"):
    monkeypatch.setenv("NUTRIAI_AGENTIC_ENABLED", "true")
    monkeypatch.setenv("USDA_API_KEY", "test-key")

    class FixedFoodAgent:
        def analyze(self, _text):
            quantity = 100.0 if text.startswith("100 g") else None
            quantity_text = "100" if quantity is not None else None
            unit = "g" if quantity is not None else None
            food = FoodItem(
                name="banana",
                quantity=quantity,
                quantity_text=quantity_text,
                unit=unit,
                preparation=None,
                source_text=text,
                issues=[] if quantity is not None else ["missing_quantity", "missing_unit"],
            )
            return FoodUnderstandingResult(
                status="success" if quantity is not None else "needs_clarification",
                foods=[food],
                questions=[] if quantity is not None else ["Please specify the amount."],
            )

    monkeypatch.setattr(
        "app.services.agentic.search_usda_foods",
        lambda query, result_limit=25: [
            __import__("app.schemas.nutrition", fromlist=["FoodMatchOption"]).FoodMatchOption(
                fdc_id=173944, name="Bananas, raw", category="Foundation",
            )
        ],
    )
    monkeypatch.setattr(
        "app.services.agentic.lookup_usda_food_by_id",
        lambda fdc_id: __import__("app.schemas.nutrition", fromlist=["FoodAnalysisResponse"]).FoodAnalysisResponse(
            fdc_id=fdc_id,
            name="Bananas, raw",
            category="Foundation",
            serving={"description": "100 g", "gram_weight": 100},
            nutrition={"calories": 89, "protein": 1.09, "carbs": 22.84, "fats": 0.33, "fiber": 2.6},
            data_source=USDA_DATA_SOURCE,
            notice="USDA FoodData Central result",
            matches=[],
        ),
    )
    service.orchestrator.food_factory = lambda _observer: FixedFoodAgent()
    service.orchestrator.provider_factory = lambda _mode, observer: BackendUSDAProvider(observer)


def test_agentic_routes_require_existing_verified_authentication(client):
    response = client.post("/api/agentic/recognitions", json={"photo_id": "a" * 24})
    retrieve = client.get("/api/agentic/workflows/" + "a" * 32)

    assert response.status_code == 401
    assert retrieve.status_code == 401


def test_successful_recognition_reuses_owned_gridfs_photo(authenticated_client, database, monkeypatch):
    monkeypatch.setenv("NUTRIAI_AGENTIC_ENABLED", "true")
    photo = _upload_photo(authenticated_client)
    vision = FakeVisionAgent()
    service = _service(authenticated_client, database, vision=vision)

    response = authenticated_client.post(
        "/api/agentic/recognitions",
        json={"photo_id": photo["id"]},
    )

    assert response.status_code == 201
    workflow = response.json()
    assert workflow["phase"] == "awaiting_confirmation"
    assert workflow["recognition"]["status"] == "needs_confirmation"
    assert workflow["recognition"]["groups"][0]["candidates"][0]["label"] == "banana"
    assert workflow["session"] is None
    assert len(authenticated_client.app.state.photo_bucket.files) == 1
    assert not Path(vision.called_path).exists()
    assert database["agentic_workflows"].documents[0]["owner_id"] == TEST_USER_ID


def test_ambiguous_image_foods_are_returned_as_unverified_candidates(authenticated_client, database, monkeypatch):
    monkeypatch.setenv("NUTRIAI_AGENTIC_ENABLED", "true")
    photo = _upload_photo(authenticated_client)
    _service(authenticated_client, database, vision=FakeVisionAgent(_recognition(labels=("dal", "soup"))))

    response = authenticated_client.post("/api/agentic/recognitions", json={"photo_id": photo["id"]})

    assert response.status_code == 201
    body = response.json()
    assert body["recognition"]["status"] == "uncertain"
    assert [candidate["label"] for candidate in body["recognition"]["groups"][0]["candidates"]] == ["dal", "soup"]
    assert body["session"] is None


def test_image_to_nutrition_handoff_uses_existing_usda_service_and_attributes_source(
    authenticated_client,
    database,
    monkeypatch,
):
    monkeypatch.setenv("NUTRIAI_AGENTIC_ENABLED", "true")
    photo = _upload_photo(authenticated_client)
    service = _service(authenticated_client, database)
    _configure_nutrition(monkeypatch, service)
    recognition = authenticated_client.post(
        "/api/agentic/recognitions", json={"photo_id": photo["id"]},
    ).json()

    response = authenticated_client.post(
        f"/api/agentic/workflows/{recognition['workflow_id']}/confirm",
        json=_meal_confirmation(recognition),
    )

    assert response.status_code == 200
    workflow = response.json()
    assert workflow["phase"] == "session_started"
    item = workflow["session"]["nutrition"]["items"][0]
    assert item["status"] == "complete"
    assert item["record"]["provenance"]["provider"] == "backend_usda"
    assert item["record"]["provenance"]["fdc_id"] == 173944
    assert Decimal(item["nutrition"]["calories"]) == Decimal("89")
    assert Decimal(workflow["session"]["nutrition"]["complete_totals"]["calories"]) == Decimal("89")
    assert "Backend attribution retained" in item["record"]["issues"][0]


def test_clarification_recovery_and_owner_scoped_recommendations(
    authenticated_client,
    database,
    monkeypatch,
):
    monkeypatch.setenv("NUTRIAI_AGENTIC_ENABLED", "true")
    photo = _upload_photo(authenticated_client)
    service = _service(authenticated_client, database)
    _configure_nutrition(monkeypatch, service, text="banana")
    recognition = authenticated_client.post(
        "/api/agentic/recognitions", json={"photo_id": photo["id"]},
    ).json()
    confirmed = _meal_confirmation(recognition)
    confirmed["confirmed_meal_text"] = "banana"
    confirmed["decisions"][0]["text_span"] = {"start": 0, "end": 6}
    workflow = authenticated_client.post(
        f"/api/agentic/workflows/{recognition['workflow_id']}/confirm",
        json=confirmed,
    ).json()
    question = workflow["session"]["questions"][0]
    reply = {
        "expected_revision": workflow["session"]["revision"],
        "request_id": "reply-one",
        "question_id": question["question_id"],
        "item_id": question["item_id"],
        "action": {"kind": "measured_grams", "grams": "100"},
    }

    updated = authenticated_client.post(
        f"/api/agentic/workflows/{recognition['workflow_id']}/clarifications",
        json=reply,
    )

    assert updated.status_code == 200
    assert updated.json()["session"]["nutrition"]["items"][0]["status"] == "complete"
    recommendations = authenticated_client.post(
        f"/api/agentic/workflows/{recognition['workflow_id']}/recommendations",
        json={"expected_revision": updated.json()["session"]["revision"]},
    )
    assert recommendations.status_code == 200
    result = recommendations.json()["recommendations"]
    assert result["generation_mode"] == "deterministic"
    assert result["citations"][0]["attribution"] == "delegated_backend_record"

    stale = authenticated_client.post(
        f"/api/agentic/workflows/{recognition['workflow_id']}/recommendations",
        json={"expected_revision": 0},
    )
    assert stale.status_code == 409


def test_confirmation_requires_explicit_user_acknowledgement(authenticated_client, database, monkeypatch):
    monkeypatch.setenv("NUTRIAI_AGENTIC_ENABLED", "true")
    photo = _upload_photo(authenticated_client)
    _service(authenticated_client, database)
    workflow = authenticated_client.post("/api/agentic/recognitions", json={"photo_id": photo["id"]}).json()
    body = _meal_confirmation(workflow)
    body["user_confirmed"] = False

    response = authenticated_client.post(
        f"/api/agentic/workflows/{workflow['workflow_id']}/confirm",
        json=body,
    )

    assert response.status_code == 422
    assert database["agentic_sessions"].documents == []


def test_missing_ai_configuration_is_a_clear_safe_error(authenticated_client, monkeypatch):
    monkeypatch.setenv("NUTRIAI_AGENTIC_ENABLED", "false")

    response = authenticated_client.post(
        "/api/agentic/recognitions",
        json={"photo_id": "a" * 24},
    )

    assert response.status_code == 503
    assert response.json()["detail"] == "Agentic AI is disabled. Set NUTRIAI_AGENTIC_ENABLED=true to enable these endpoints."


def test_missing_usda_key_does_not_start_nutrition_workflow(authenticated_client, database, monkeypatch):
    monkeypatch.setenv("NUTRIAI_AGENTIC_ENABLED", "true")
    monkeypatch.setenv("USDA_API_KEY", "")
    photo = _upload_photo(authenticated_client)
    _service(authenticated_client, database)
    recognition = authenticated_client.post("/api/agentic/recognitions", json={"photo_id": photo["id"]}).json()

    response = authenticated_client.post(
        f"/api/agentic/workflows/{recognition['workflow_id']}/confirm",
        json=_meal_confirmation(recognition),
    )

    assert response.status_code == 503
    assert "not configured" in response.json()["detail"]
    assert database["agentic_sessions"].documents == []


def test_vision_timeout_and_upstream_failure_map_to_safe_statuses(authenticated_client, database, monkeypatch):
    monkeypatch.setenv("NUTRIAI_AGENTIC_ENABLED", "true")
    photo = _upload_photo(authenticated_client)
    _service(authenticated_client, database, vision=FakeVisionAgent(error=VisionRuntimeError("timeout")))

    timeout = authenticated_client.post("/api/agentic/recognitions", json={"photo_id": photo["id"]})
    assert timeout.status_code == 504
    assert timeout.json()["detail"] == "The local vision operation exceeded its time limit."

    authenticated_client.app.state.agentic_service.vision_agent = FakeVisionAgent(
        error=VisionRuntimeError("service_unavailable"),
    )
    unavailable = authenticated_client.post("/api/agentic/recognitions", json={"photo_id": photo["id"]})
    assert unavailable.status_code == 503
    assert "Ollama service is unavailable" in unavailable.json()["detail"]


def test_cross_user_workflow_access_returns_not_found(authenticated_client, client, database, monkeypatch):
    monkeypatch.setenv("NUTRIAI_AGENTIC_ENABLED", "true")
    photo = _upload_photo(authenticated_client)
    _service(authenticated_client, database)
    workflow = authenticated_client.post("/api/agentic/recognitions", json={"photo_id": photo["id"]}).json()
    client.app.dependency_overrides[get_current_user] = lambda: AuthenticatedUser(user_id=OTHER_USER_ID)

    response = client.get(f"/api/agentic/workflows/{workflow['workflow_id']}")

    assert response.status_code == 404
    assert response.json() == {"detail": "Image workflow not found."}


def test_recognition_rejects_photo_owned_by_another_user(authenticated_client, client, monkeypatch):
    monkeypatch.setenv("NUTRIAI_AGENTIC_ENABLED", "true")
    photo = _upload_photo(authenticated_client)
    client.app.dependency_overrides[get_current_user] = lambda: AuthenticatedUser(user_id=OTHER_USER_ID)

    response = client.post("/api/agentic/recognitions", json={"photo_id": photo["id"]})

    assert response.status_code == 404
    assert response.json() == {"detail": "Food image not found"}


def test_mongo_session_store_reopens_sessions_and_hides_foreign_sessions(database):
    settings = __import__("agentic_ai.orchestration_config", fromlist=["OrchestrationSettings"]).OrchestrationSettings()
    store = MongoSessionStore(database["agentic_sessions"], database["agentic_session_locks"], settings)
    state = __import__("agentic_ai.orchestration.state", fromlist=["SessionState"]).SessionState.model_validate({
        "owner": TEST_USER_ID,
        "original_text": "Nothing",
        "provider": "live",
        "response": {
            "session_id": "session-a",
            "revision": 0,
            "status": "waiting_for_retry",
            "created_at": time.time(),
            "expires_at": time.time() + 4000,
        },
    })
    store.create(state)
    reloaded = MongoSessionStore(database["agentic_sessions"], database["agentic_session_locks"], settings)

    assert reloaded.get("session-a", TEST_USER_ID).revision == 0
    try:
        reloaded.get("session-a", OTHER_USER_ID)
    except Exception as error:
        assert getattr(error, "code", None) == "session_not_found"
    else:
        raise AssertionError("foreign session should not be visible")


def test_rate_limiter_covers_agentic_api_requests(client):
    from app.rate_limit import FoodRateLimitSettings, InMemoryFoodRateLimiter

    client.app.state.food_rate_limiter = InMemoryFoodRateLimiter(
        FoodRateLimitSettings(agentic_requests=1),
    )
    first = client.get("/api/agentic/workflows/" + "a" * 32)
    second = client.get("/api/agentic/workflows/" + "b" * 32)

    assert first.status_code == 401
    assert second.status_code == 429
    assert second.headers["retry-after"]
