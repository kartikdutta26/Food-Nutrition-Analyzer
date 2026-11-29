from datetime import UTC, date, datetime, timedelta

from fastapi import APIRouter, Depends, Query
from pymongo.database import Database

from app.auth import AuthenticatedUser, get_current_user
from app.database import get_database
from app.schemas.nutrition import DailyNutritionResponse, NutritionTrendsResponse
from app.services.meals import daily_nutrition, nutrition_trends


router = APIRouter(prefix="/api/nutrition", tags=["nutrition"])


@router.get("/daily", response_model=DailyNutritionResponse)
def get_daily_nutrition(
    current_user: AuthenticatedUser = Depends(get_current_user),
    meal_date: date = Query(
        alias="date",
        description="Required UTC day in YYYY-MM-DD format.",
    ),
    database: Database = Depends(get_database),
) -> DailyNutritionResponse:
    return daily_nutrition(database, current_user.user_id, meal_date)


@router.get("/trends", response_model=NutritionTrendsResponse)
def get_nutrition_trends(
    current_user: AuthenticatedUser = Depends(get_current_user),
    days: int = Query(
        default=7,
        ge=1,
        le=90,
        description="Number of days in the trend period (1–90). Defaults to 7.",
    ),
    start_date: date | None = Query(
        default=None,
        description="Optional start date in YYYY-MM-DD format. Overrides days when provided.",
    ),
    end_date: date | None = Query(
        default=None,
        description="Optional end date in YYYY-MM-DD format. Defaults to today UTC.",
    ),
    database: Database = Depends(get_database),
) -> NutritionTrendsResponse:
    effective_end = end_date or datetime.now(UTC).date()
    if start_date is not None:
        effective_start = start_date
    else:
        effective_start = effective_end - timedelta(days=days - 1)
    return nutrition_trends(database, current_user.user_id, effective_start, effective_end)
