import logging

import anyio
from fastapi import APIRouter, Depends, HTTPException, Path, Request
from gridfs import GridFSBucket
from pymongo.database import Database

from agentic_ai.errors import FoodUnderstandingError
from agentic_ai.nutrition_errors import NutritionError
from agentic_ai.orchestration_errors import OrchestrationError
from agentic_ai.recommendation_errors import RecommendationError
from agentic_ai.schemas.orchestration import ReplyRequest, RetryRequest
from agentic_ai.vision_errors import VisionContractError
from agentic_ai.vision_runtime_errors import VisionRuntimeError

from app.api.user_photos import get_photo_bucket
from app.auth import AuthenticatedUser, get_current_user
from app.database import get_database
from app.schemas.agentic import (
    AgenticRecommendationRequest,
    AgenticWorkflowResponse,
    ImageConfirmationRequest,
    ImageRecognitionRequest,
)
from app.services.agentic import AgenticService, AgenticServiceError


router = APIRouter(prefix="/api/agentic", tags=["agentic food analysis"])
_LOGGER = logging.getLogger(__name__)
_WORKFLOW_ID = r"^[A-Za-z0-9_-]{32,64}$"


def get_agentic_service(
    request: Request,
    database: Database = Depends(get_database),
    bucket: GridFSBucket = Depends(get_photo_bucket),
) -> AgenticService:
    service = getattr(request.app.state, "agentic_service", None)
    if service is None:
        service = AgenticService(database, bucket)
        request.app.state.agentic_service = service
    return service


async def _run_agentic(service: AgenticService, operation):
    try:
        with anyio.fail_after(service.total_timeout_seconds):
            return await anyio.to_thread.run_sync(operation, abandon_on_cancel=True)
    except TimeoutError:
        raise HTTPException(
            status_code=504,
            detail="The Agentic AI request exceeded its time limit. Retrieve the workflow to check its current state.",
        ) from None
    except HTTPException:
        raise
    except Exception as error:
        raise _safe_agentic_http_error(error) from None


def _safe_agentic_http_error(error: Exception) -> HTTPException:
    if isinstance(error, AgenticServiceError):
        return HTTPException(status_code=error.status_code, detail=error.detail)
    if isinstance(error, VisionRuntimeError):
        status_code = 504 if error.code == "timeout" else 503 if error.code in {
            "service_unavailable", "model_missing", "vision_unavailable",
            "unsupported_runtime", "insufficient_memory", "memory_unavailable",
        } else 502
        return HTTPException(status_code=status_code, detail=str(error))
    if isinstance(error, FoodUnderstandingError):
        if error.code == "invalid_input":
            return HTTPException(status_code=422, detail="The confirmed meal description is invalid.")
        if error.code == "ollama_timeout":
            return HTTPException(status_code=504, detail="The local text model took too long to respond.")
        if error.code in {"ollama_unavailable", "model_not_found", "configuration_error"}:
            return HTTPException(status_code=503, detail="The local text model is not ready. Check the documented Ollama setup.")
        return HTTPException(status_code=502, detail="The local text model returned an unusable response.")
    if isinstance(error, VisionContractError):
        status_code = 409 if error.code == "stale_result" else 422
        return HTTPException(status_code=status_code, detail=str(error))
    if isinstance(error, OrchestrationError):
        if error.code in {"session_not_found", "invalid_owner_context"}:
            return HTTPException(status_code=404, detail="Nutrition workflow not found.")
        if error.code in {"stale_revision", "duplicate_request", "session_not_actionable", "confirmation_consumed"}:
            return HTTPException(status_code=409, detail="The workflow changed. Retrieve its latest state and try again.")
        if error.code in {"invalid_request", "request_size_limit", "stale_question", "cross_item_response", "action_not_allowed", "invalid_food_selection", "invalid_portion_selection", "invalid_preparation"}:
            return HTTPException(status_code=422, detail="The clarification does not match the current question.")
        if error.code in {"active_session_limit", "store_memory_limit", "session_memory_limit", "tool_calls_limit", "http_attempts_limit", "turns_limit"}:
            return HTTPException(status_code=429, detail="The nutrition workflow reached a configured limit.")
        return HTTPException(status_code=502, detail="The nutrition workflow could not be completed safely.")
    if isinstance(error, RecommendationError):
        if error.code == "stale_revision":
            return HTTPException(status_code=409, detail="The session changed. Retrieve the latest state before requesting recommendations.")
        if error.code in {"invalid_input", "input_limit"}:
            return HTTPException(status_code=422, detail="The recommendation request is invalid.")
        return HTTPException(status_code=502, detail="Recommendations could not be produced safely.")
    if isinstance(error, NutritionError):
        if error.code == "usda_timeout":
            return HTTPException(status_code=504, detail="USDA FoodData Central took too long to respond.")
        if error.code == "usda_credentials_missing":
            return HTTPException(status_code=503, detail="USDA nutrition analysis is not configured on the backend.")
        return HTTPException(status_code=502, detail="USDA nutrition evidence could not be retrieved or validated.")
    _LOGGER.error(
        "Agentic AI operation failed (exception_type=%s)",
        type(error).__name__,
    )
    return HTTPException(status_code=502, detail="Agentic AI could not complete this request safely.")


@router.post("/recognitions", response_model=AgenticWorkflowResponse, status_code=201)
async def recognize_uploaded_photo(
    body: ImageRecognitionRequest,
    request: Request,
    current_user: AuthenticatedUser = Depends(get_current_user),
    service: AgenticService = Depends(get_agentic_service),
) -> AgenticWorkflowResponse:
    return await _run_agentic(
        service,
        lambda: service.recognize_photo(body.photo_id, current_user.user_id),
    )


@router.get("/workflows/{workflow_id}", response_model=AgenticWorkflowResponse)
def get_workflow(
    request: Request,
    workflow_id: str = Path(pattern=_WORKFLOW_ID),
    current_user: AuthenticatedUser = Depends(get_current_user),
    service: AgenticService = Depends(get_agentic_service),
) -> AgenticWorkflowResponse:
    try:
        return service.get_workflow(workflow_id, current_user.user_id)
    except Exception as error:
        raise _safe_agentic_http_error(error) from None


@router.post("/workflows/{workflow_id}/confirm", response_model=AgenticWorkflowResponse)
async def confirm_recognition(
    body: ImageConfirmationRequest,
    request: Request,
    workflow_id: str = Path(pattern=_WORKFLOW_ID),
    current_user: AuthenticatedUser = Depends(get_current_user),
    service: AgenticService = Depends(get_agentic_service),
) -> AgenticWorkflowResponse:
    return await _run_agentic(
        service,
        lambda: service.confirm(workflow_id, current_user.user_id, body),
    )


@router.post("/workflows/{workflow_id}/clarifications", response_model=AgenticWorkflowResponse)
async def answer_clarification(
    body: ReplyRequest,
    request: Request,
    workflow_id: str = Path(pattern=_WORKFLOW_ID),
    current_user: AuthenticatedUser = Depends(get_current_user),
    service: AgenticService = Depends(get_agentic_service),
) -> AgenticWorkflowResponse:
    return await _run_agentic(
        service,
        lambda: service.respond(workflow_id, current_user.user_id, body),
    )


@router.post("/workflows/{workflow_id}/retry", response_model=AgenticWorkflowResponse)
async def retry_workflow(
    body: RetryRequest,
    request: Request,
    workflow_id: str = Path(pattern=_WORKFLOW_ID),
    current_user: AuthenticatedUser = Depends(get_current_user),
    service: AgenticService = Depends(get_agentic_service),
) -> AgenticWorkflowResponse:
    return await _run_agentic(
        service,
        lambda: service.retry(workflow_id, current_user.user_id, body),
    )


@router.post("/workflows/{workflow_id}/recommendations", response_model=AgenticWorkflowResponse)
def get_recommendations(
    body: AgenticRecommendationRequest,
    workflow_id: str = Path(pattern=_WORKFLOW_ID),
    current_user: AuthenticatedUser = Depends(get_current_user),
    service: AgenticService = Depends(get_agentic_service),
) -> AgenticWorkflowResponse:
    try:
        return service.recommend(workflow_id, current_user.user_id, body)
    except Exception as error:
        raise _safe_agentic_http_error(error) from None
