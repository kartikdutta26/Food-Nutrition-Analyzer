import logging

import anyio
from fastapi import APIRouter, HTTPException, Query

from app.schemas.nutrition import (
    FoodAnalysisRequest,
    FoodAnalysisResponse,
    FoodSearchResponse,
)
from app.services.food_analysis import analyze_food
from app.services.usda import search_usda_foods


router = APIRouter(prefix="/api/food", tags=["food"])
ANALYSIS_TOTAL_TIMEOUT_SECONDS = 18.0
SEARCH_TOTAL_TIMEOUT_SECONDS = 10.0
_LOGGER = logging.getLogger(__name__)


@router.get("/search", response_model=FoodSearchResponse)
async def search(query: str = Query(min_length=2, max_length=120)) -> FoodSearchResponse:
    """Return USDA food suggestions without loading full nutrition details."""
    try:
        with anyio.fail_after(SEARCH_TOTAL_TIMEOUT_SECONDS):
            items = await anyio.to_thread.run_sync(
                search_usda_foods,
                query,
                abandon_on_cancel=True,
            )
        return FoodSearchResponse(items=items)
    except TimeoutError:
        _LOGGER.warning(
            "USDA request failed operation=search status=none error_category=route_timeout"
        )
        raise HTTPException(
            status_code=504,
            detail="USDA food suggestions took too long to load. Try again.",
        ) from None


@router.post("/analyze", response_model=FoodAnalysisResponse)
async def analyze(request: FoodAnalysisRequest) -> FoodAnalysisResponse:
    """Return a sample preset or USDA FoodData Central nutrition lookup."""
    try:
        with anyio.fail_after(ANALYSIS_TOTAL_TIMEOUT_SECONDS):
            return await anyio.to_thread.run_sync(
                analyze_food,
                request,
                abandon_on_cancel=True,
            )
    except TimeoutError:
        _LOGGER.warning(
            "USDA request failed operation=analysis status=none error_category=route_timeout"
        )
        raise HTTPException(
            status_code=504,
            detail="FoodData Central lookup exceeded its time limit. Try again shortly.",
        ) from None
