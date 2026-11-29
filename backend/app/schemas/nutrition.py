from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class NutritionValues(BaseModel):
    """Nutrition values per serving, with grams for macros and fiber."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    calories: float = Field(ge=0, le=100_000, description="kcal per serving")
    protein: float = Field(ge=0, le=10_000, description="grams per serving")
    carbs: float = Field(ge=0, le=10_000, description="grams per serving")
    fats: float = Field(ge=0, le=10_000, description="grams per serving")
    fiber: float | None = Field(
        default=0,
        ge=0,
        le=10_000,
        description="grams per serving, or null when the source does not report it",
    )


class FoodServing(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    description: str = Field(min_length=1, max_length=200)
    gram_weight: float = Field(gt=0, le=100_000)


class CustomFoodServing(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    size: float = Field(gt=0, le=100_000, allow_inf_nan=False)
    unit: str = Field(min_length=1, max_length=24)


class FoodMicronutrients(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    sodium_mg: float | None = Field(default=None, ge=0, le=1_000_000)
    potassium_mg: float | None = Field(default=None, ge=0, le=1_000_000)
    calcium_mg: float | None = Field(default=None, ge=0, le=1_000_000)
    iron_mg: float | None = Field(default=None, ge=0, le=1_000_000)
    vitamin_a_mcg: float | None = Field(default=None, ge=0, le=1_000_000)
    vitamin_c_mg: float | None = Field(default=None, ge=0, le=1_000_000)


class FoodAnalysisRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    preset_id: str | None = Field(default=None, min_length=1, max_length=80)
    food_name: str | None = Field(default=None, min_length=1, max_length=120)
    fdc_id: int | None = Field(default=None, gt=0)

    @model_validator(mode="after")
    def require_one_food_identifier(self):
        if not self.preset_id and not self.food_name:
            raise ValueError(
                "Provide 'preset_id' or 'food_name'; an 'fdc_id' requires its food_name."
            )
        if self.preset_id and self.food_name:
            raise ValueError(
                "Send only one of 'preset_id' or 'food_name'; remove the other field."
            )
        if self.preset_id and self.fdc_id is not None:
            raise ValueError("Send 'preset_id' alone, or 'food_name' with a USDA 'fdc_id'.")
        return self


class FoodMatchOption(BaseModel):
    model_config = ConfigDict(extra="forbid")

    fdc_id: int = Field(gt=0)
    name: str = Field(min_length=1, max_length=400)
    category: str | None = None


class FoodSearchResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[FoodMatchOption] = Field(default_factory=list)


class FoodAnalysisResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    preset_id: str | None = None
    fdc_id: int | None = None
    name: str = Field(min_length=1, max_length=400)
    category: str | None = None
    serving: FoodServing | None = None
    nutrition: NutritionValues
    data_source: Literal["sample_preset", "usda_food_data_central"]
    notice: str
    matches: list[FoodMatchOption] = Field(default_factory=list)


class MealCreateRequest(BaseModel):
    """Log a preset, owned custom food, USDA lookup, or user-supplied values."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    preset_id: str | None = Field(default=None, min_length=1, max_length=80)
    custom_food_id: str | None = Field(default=None, pattern=r"^[0-9a-fA-F]{24}$")
    name: str | None = Field(default=None, min_length=1, max_length=400)
    nutrition: NutritionValues | None = None
    data_source: Literal["user_provided", "usda_food_data_central"] = "user_provided"
    fdc_id: int | None = Field(default=None, gt=0)
    serving: FoodServing | None = None
    photo_id: str | None = Field(
        default=None,
        pattern=r"^[0-9a-fA-F]{24}$",
        description="Optional ID of an owned uploaded food image.",
    )
    meal_slot: Literal["Breakfast", "Lunch", "Dinner", "Snack"] = "Lunch"
    consumed_at: datetime | None = None

    @field_validator("meal_slot", mode="before")
    @classmethod
    def normalize_meal_slot(cls, value):
        if isinstance(value, str):
            allowed = {
                "breakfast": "Breakfast",
                "lunch": "Lunch",
                "dinner": "Dinner",
                "snack": "Snack",
            }
            return allowed.get(value.strip().casefold(), value)
        return value

    @model_validator(mode="after")
    def validate_source(self):
        if self.custom_food_id:
            if any(value is not None for value in (self.preset_id, self.name, self.nutrition, self.fdc_id, self.serving)):
                raise ValueError("When 'custom_food_id' is supplied, omit food and nutrition fields")
            if self.data_source != "user_provided":
                raise ValueError("Custom food source is supplied by the server")
            return self
        if self.preset_id:
            if (
                self.name is not None
                or self.nutrition is not None
                or self.data_source != "user_provided"
                or self.fdc_id is not None
                or self.serving is not None
            ):
                raise ValueError(
                    "When 'preset_id' is supplied, omit custom nutrition and source fields; "
                    "the server supplies the preset values."
                )
        elif self.name is None and self.nutrition is None:
            raise ValueError(
                "Provide 'preset_id' alone, or provide both 'name' and 'nutrition'."
            )
        elif self.name is None:
            raise ValueError(
                "'name' is required with caller-provided 'nutrition'; "
                "or use 'preset_id' alone."
            )
        elif self.nutrition is None:
            raise ValueError(
                "'nutrition' is required with a custom 'name'; include calories, "
                "protein, carbs, and fats (fiber is optional), or use 'preset_id'."
            )
        elif self.data_source == "usda_food_data_central":
            if self.fdc_id is None or self.serving is None:
                raise ValueError(
                    "USDA meal records require 'fdc_id' and 'serving' from the food lookup."
                )
        elif self.fdc_id is not None or self.serving is not None:
            raise ValueError(
                "'fdc_id' and 'serving' are only supported for USDA FoodData Central meals."
            )
        return self


class MealUpdateRequest(BaseModel):
    """Supported editable fields for an existing owned meal."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str | None = Field(default=None, min_length=1, max_length=400)
    meal_slot: Literal["Breakfast", "Lunch", "Dinner", "Snack"] | None = None
    consumed_at: datetime | None = None
    nutrition: NutritionValues | None = None

    @field_validator("meal_slot", mode="before")
    @classmethod
    def normalize_meal_slot(cls, value):
        if isinstance(value, str):
            allowed = {
                "breakfast": "Breakfast",
                "lunch": "Lunch",
                "dinner": "Dinner",
                "snack": "Snack",
            }
            return allowed.get(value.strip().casefold(), value)
        return value

    @model_validator(mode="after")
    def validate_partial_update(self):
        if not self.model_fields_set:
            raise ValueError("Provide at least one supported meal field to update.")
        for field_name in self.model_fields_set:
            if getattr(self, field_name) is None:
                raise ValueError(f"'{field_name}' cannot be null.")
        return self


class MealResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    preset_id: str | None = None
    name: str
    meal_slot: Literal["Breakfast", "Lunch", "Dinner", "Snack"]
    consumed_at: datetime
    meal_day: date
    nutrition: NutritionValues
    data_source: Literal["sample_preset", "user_provided", "usda_food_data_central", "custom_food"]
    fdc_id: int | None = None
    serving: FoodServing | None = None
    custom_food_id: str | None = None
    custom_serving: CustomFoodServing | None = None
    micronutrients: FoodMicronutrients | None = None
    photo_id: str | None = None


class MealListResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[MealResponse]
    count: int


class DailyNutritionResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    date: date
    meal_count: int
    totals: NutritionValues


class DailyNutritionTrendDay(BaseModel):
    model_config = ConfigDict(extra="forbid")

    date: date
    meal_count: int = Field(ge=0)
    totals: NutritionValues
    has_data: bool


class NutritionTrendsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    start_date: date
    end_date: date
    days_count: int = Field(ge=1)
    logged_days_count: int = Field(ge=0)
    daily_trends: list[DailyNutritionTrendDay]
    averages: NutritionValues


class NutritionTargets(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    calories: float = Field(gt=0, le=100_000)
    protein: float = Field(gt=0, le=10_000)
    carbs: float = Field(gt=0, le=10_000)
    fats: float = Field(gt=0, le=10_000)


class ProfileUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str | None = Field(default=None, max_length=120)
    age: int | None = Field(default=None, ge=1, le=120)
    height_cm: float | None = Field(default=None, ge=30, le=300, allow_inf_nan=False)
    weight_kg: float | None = Field(default=None, gt=0, le=700, allow_inf_nan=False)
    activity_level: Literal["Sedentary", "Light", "Moderate", "Active"] | None = None
    goal: Literal["Gain Muscle", "Maintain Weight", "Lose Weight"] | None = None
    water_liters: float | None = Field(default=None, ge=0, le=20, allow_inf_nan=False)

    dietary_preferences: (
        list[Annotated[str, Field(min_length=1, max_length=80)]] | None
    ) = Field(
        default=None,
        max_length=30,
        description=(
            "Up to 30 non-empty preference labels; use [] to clear the list."
        ),
    )
    targets: NutritionTargets | None = None

    @field_validator("name", mode="before")
    @classmethod
    def normalize_empty_name(cls, value):
        if isinstance(value, str) and not value.strip():
            return None
        return value

    @model_validator(mode="after")
    def require_update(self):
        fields = self.model_fields_set
        if not fields:
            raise ValueError(
                "Provide at least one profile field to update."
            )
        if "dietary_preferences" in fields and self.dietary_preferences is None:
            raise ValueError(
                "'dietary_preferences' cannot be null; provide an array "
                "(use [] to clear it) or omit the field."
            )
        if "targets" in fields and self.targets is None:
            raise ValueError(
                "'targets' cannot be null; provide all four target values "
                "or omit the field."
            )
        return self


class ProfileResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = None
    age: int | None = None
    height_cm: float | None = None
    weight_kg: float | None = None
    activity_level: Literal["Sedentary", "Light", "Moderate", "Active"] | None = None
    goal: Literal["Gain Muscle", "Maintain Weight", "Lose Weight"] | None = None
    water_liters: float | None = None
    dietary_preferences: list[str]
    targets: NutritionTargets | None = None
    updated_at: datetime | None = None


class RootResponse(BaseModel):
    message: str


class HealthResponse(BaseModel):
    status: Literal["healthy"]
    service: str


class DatabaseHealthResponse(BaseModel):
    status: Literal["connected"]
    database: str
