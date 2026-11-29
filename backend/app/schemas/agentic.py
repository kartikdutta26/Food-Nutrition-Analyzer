from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from agentic_ai.schemas.orchestration import SessionResponse
from agentic_ai.schemas.recommendation import RecommendationResult
from agentic_ai.schemas.vision import (
    GroupConfirmation,
    ImageFoodRecognitionResult,
)


class AgenticRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class ImageRecognitionRequest(AgenticRequest):
    photo_id: str = Field(pattern=r"^[0-9a-fA-F]{24}$")


class ImageConfirmationRequest(AgenticRequest):
    user_confirmed: Literal[True]
    confirmed_meal_text: str = Field(min_length=1, max_length=4000)
    acknowledged_question_ids: list[str] = Field(min_length=1, max_length=25)
    decisions: list[GroupConfirmation] = Field(default_factory=list, max_length=8)


class AgenticRecommendationRequest(AgenticRequest):
    expected_revision: int = Field(ge=0, strict=True)


class AgenticWorkflowResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    workflow_id: str = Field(min_length=32, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    phase: Literal[
        "awaiting_confirmation",
        "starting",
        "session_started",
        "start_failed",
    ]
    expires_at: datetime
    recognition_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    recognition: ImageFoodRecognitionResult
    session: SessionResponse | None = None
    recommendations: RecommendationResult | None = None
