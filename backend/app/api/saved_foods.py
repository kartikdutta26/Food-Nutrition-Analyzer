from typing import Annotated

from fastapi import APIRouter, Depends, Path, Response, status
from pymongo.database import Database

from app.auth import AuthenticatedUser, get_current_user
from app.database import get_database
from app.schemas.nutrition import MealResponse
from app.schemas.saved_foods import (
    CustomFoodCreateRequest,
    CustomFoodResponse,
    CustomFoodUpdateRequest,
    FavoriteCreateRequest,
    FavoriteLogRequest,
    FavoriteResponse,
)
from app.services.saved_foods import (
    add_favorite,
    create_custom_food,
    delete_custom_food,
    get_custom_food,
    list_custom_foods,
    list_favorites,
    log_favorite,
    remove_favorite,
    update_custom_food,
)


router = APIRouter(tags=["saved foods"])
_OBJECT_ID_PATH = r"^[0-9a-fA-F]{24}$"


@router.post("/api/custom-foods", response_model=CustomFoodResponse, status_code=status.HTTP_201_CREATED)
def create_custom_food_endpoint(
    request: CustomFoodCreateRequest,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    database: Database = Depends(get_database),
) -> CustomFoodResponse:
    return create_custom_food(database, current_user.user_id, request)


@router.get("/api/custom-foods", response_model=list[CustomFoodResponse])
def list_custom_foods_endpoint(
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    database: Database = Depends(get_database),
) -> list[CustomFoodResponse]:
    return list_custom_foods(database, current_user.user_id)


@router.get("/api/custom-foods/{food_id}", response_model=CustomFoodResponse)
def get_custom_food_endpoint(
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    food_id: Annotated[str, Path(pattern=_OBJECT_ID_PATH)],
    database: Database = Depends(get_database),
) -> CustomFoodResponse:
    return get_custom_food(database, current_user.user_id, food_id)


@router.patch("/api/custom-foods/{food_id}", response_model=CustomFoodResponse)
def update_custom_food_endpoint(
    request: CustomFoodUpdateRequest,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    food_id: Annotated[str, Path(pattern=_OBJECT_ID_PATH)],
    database: Database = Depends(get_database),
) -> CustomFoodResponse:
    return update_custom_food(database, current_user.user_id, food_id, request)


@router.delete("/api/custom-foods/{food_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_custom_food_endpoint(
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    food_id: Annotated[str, Path(pattern=_OBJECT_ID_PATH)],
    database: Database = Depends(get_database),
) -> Response:
    delete_custom_food(database, current_user.user_id, food_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/api/favorites", response_model=list[FavoriteResponse])
def get_favorites_endpoint(
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    database: Database = Depends(get_database),
) -> list[FavoriteResponse]:
    return list_favorites(database, current_user.user_id)


@router.post("/api/favorites", response_model=FavoriteResponse, status_code=status.HTTP_201_CREATED)
def add_favorite_endpoint(
    request: FavoriteCreateRequest,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    database: Database = Depends(get_database),
) -> FavoriteResponse:
    return add_favorite(database, current_user.user_id, request)


@router.post("/api/favorites/{favorite_id}/log", response_model=MealResponse, status_code=status.HTTP_201_CREATED)
def log_favorite_endpoint(
    request: FavoriteLogRequest,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    favorite_id: Annotated[str, Path(pattern=_OBJECT_ID_PATH)],
    database: Database = Depends(get_database),
) -> MealResponse:
    return log_favorite(database, current_user.user_id, favorite_id, request)


@router.delete("/api/favorites/{favorite_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_favorite_endpoint(
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    favorite_id: Annotated[str, Path(pattern=_OBJECT_ID_PATH)],
    database: Database = Depends(get_database),
) -> Response:
    remove_favorite(database, current_user.user_id, favorite_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
