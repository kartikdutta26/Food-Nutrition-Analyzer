from datetime import date, datetime

from pydantic import BaseModel, ConfigDict, Field, model_validator


class HydrationCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    amount_ml: float = Field(gt=0, le=10_000)
    consumed_at: datetime | None = None


class HydrationUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    amount_ml: float | None = Field(default=None, gt=0, le=10_000)
    consumed_at: datetime | None = None

    @model_validator(mode="after")
    def require_supported_update(self):
        if not self.model_fields_set:
            raise ValueError("Provide amount_ml or consumed_at to update a water entry.")
        if "amount_ml" in self.model_fields_set and self.amount_ml is None:
            raise ValueError("amount_ml cannot be null.")
        if "consumed_at" in self.model_fields_set and self.consumed_at is None:
            raise ValueError("consumed_at cannot be null.")
        return self


class HydrationEntry(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    amount_ml: float = Field(gt=0, le=10_000)
    consumed_at: datetime
    hydration_day: date


class HydrationDayResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    date: date
    items: list[HydrationEntry]
    intake_count: int = Field(ge=0)
    total_ml: float = Field(ge=0)
    target_ml: float | None = Field(default=None, gt=0)
    progress_percent: float | None = Field(default=None, ge=0)
