from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.nutrition import (
    FoodMicronutrients,
    FoodServing,
    NutritionValues,
)


class CustomFoodNutrition(NutritionValues):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    micronutrients: FoodMicronutrients | None = None


class CustomFoodCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=500)
    serving_size: float = Field(gt=0, le=100_000, allow_inf_nan=False)
    serving_unit: str = Field(min_length=1, max_length=24)
    nutrition: CustomFoodNutrition

    @field_validator("serving_unit")
    @classmethod
    def normalize_serving_unit(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Serving unit cannot be empty")
        return value.strip()


class CustomFoodUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=500)
    serving_size: float | None = Field(default=None, gt=0, le=100_000, allow_inf_nan=False)
    serving_unit: str | None = Field(default=None, min_length=1, max_length=24)
    nutrition: CustomFoodNutrition | None = None

    @field_validator("serving_unit")
    @classmethod
    def normalize_serving_unit(cls, value: str | None) -> str | None:
        if value is not None and not value.strip():
            raise ValueError("Serving unit cannot be empty")
        return value.strip() if value is not None else value

    @model_validator(mode="after")
    def require_update(self):
        if not self.model_fields_set:
            raise ValueError("Provide at least one custom food field to update")
        for field_name in self.model_fields_set:
            if field_name != "description" and getattr(self, field_name) is None:
                raise ValueError(f"'{field_name}' cannot be null")
        return self


class CustomFoodResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    name: str
    description: str | None = None
    serving_size: float
    serving_unit: str
    nutrition: CustomFoodNutrition
    created_at: datetime
    updated_at: datetime


class FavoriteCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    food_type: Literal["custom_food", "sample_preset", "usda_food_data_central"]
    food_id: str = Field(min_length=1, max_length=80)
    # USDA entries need a validated snapshot; custom foods and presets are resolved
    # from their owner-scoped record or the server's supported preset catalogue.
    name: str | None = Field(default=None, min_length=1, max_length=400)
    nutrition: NutritionValues | None = None
    serving: FoodServing | None = None

    @model_validator(mode="after")
    def validate_food_reference(self):
        if self.food_type == "custom_food":
            if not _is_object_id(self.food_id):
                raise ValueError("Custom food ID must be a valid id")
            if any(value is not None for value in (self.name, self.nutrition, self.serving)):
                raise ValueError("Custom food favorites are resolved from the saved food")
        elif self.food_type == "sample_preset":
            if any(value is not None for value in (self.name, self.nutrition, self.serving)):
                raise ValueError("Preset favorites are resolved from the supported preset list")
        elif self.food_type == "usda_food_data_central":
            if not self.food_id.isdigit() or int(self.food_id) <= 0:
                raise ValueError("USDA food ID must be a positive FoodData Central ID")
            if self.name is None or self.nutrition is None or self.serving is None:
                raise ValueError("USDA favorites require name, nutrition, and serving details")
        return self


class FavoriteResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    food_type: Literal["custom_food", "sample_preset", "usda_food_data_central"]
    food_id: str
    name: str
    nutrition: CustomFoodNutrition
    serving: FoodServing | None = None
    serving_size: float | None = None
    serving_unit: str | None = None
    description: str | None = None
    created_at: datetime


class FavoriteLogRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    meal_slot: Literal["Breakfast", "Lunch", "Dinner", "Snack"] = "Lunch"
    consumed_at: datetime | None = None

    @field_validator("meal_slot", mode="before")
    @classmethod
    def normalize_meal_slot(cls, value):
        if isinstance(value, str):
            allowed = {slot.casefold(): slot for slot in ("Breakfast", "Lunch", "Dinner", "Snack")}
            return allowed.get(value.strip().casefold(), value)
        return value


class MealReuseRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    meal_slot: Literal["Breakfast", "Lunch", "Dinner", "Snack"]
    consumed_at: datetime | None = None

    @field_validator("meal_slot", mode="before")
    @classmethod
    def normalize_meal_slot(cls, value):
        if isinstance(value, str):
            allowed = {slot.casefold(): slot for slot in ("Breakfast", "Lunch", "Dinner", "Snack")}
            return allowed.get(value.strip().casefold(), value)
        return value


def _is_object_id(value: str) -> bool:
    return len(value) == 24 and all(char in "0123456789abcdefABCDEF" for char in value)
