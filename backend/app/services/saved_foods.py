from datetime import UTC, datetime

from bson import ObjectId
from fastapi import HTTPException
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError
from pymongo.database import Database

from app.schemas.nutrition import MealCreateRequest, NutritionValues
from app.schemas.saved_foods import (
    CustomFoodCreateRequest,
    CustomFoodNutrition,
    CustomFoodResponse,
    CustomFoodUpdateRequest,
    FavoriteCreateRequest,
    FavoriteLogRequest,
    FavoriteResponse,
)
from app.services.food_analysis import PRESETS_BY_ID
from app.services.meals import create_meal


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _serialize_custom_food(document: dict) -> CustomFoodResponse:
    return CustomFoodResponse(
        id=str(document["_id"]),
        name=document["name"],
        description=document.get("description"),
        serving_size=document["serving_size"],
        serving_unit=document["serving_unit"],
        nutrition=CustomFoodNutrition.model_validate(document["nutrition"]),
        created_at=document["created_at"],
        updated_at=document["updated_at"],
    )


def create_custom_food(
    database: Database,
    user_id: str,
    request: CustomFoodCreateRequest,
) -> CustomFoodResponse:
    now = _utc_now()
    document = request.model_dump()
    document.update({"_id": ObjectId(), "user_id": user_id, "created_at": now, "updated_at": now})
    database["user_custom_foods"].insert_one(document)
    return _serialize_custom_food(document)


def list_custom_foods(database: Database, user_id: str) -> list[CustomFoodResponse]:
    return [
        _serialize_custom_food(document)
        for document in database["user_custom_foods"].find({"user_id": user_id}).sort("created_at", -1)
    ]


def get_custom_food(database: Database, user_id: str, food_id: str) -> CustomFoodResponse:
    if not ObjectId.is_valid(food_id):
        raise HTTPException(status_code=422, detail="food_id must be a valid id")
    document = database["user_custom_foods"].find_one({
        "_id": ObjectId(food_id),
        "user_id": user_id,
    })
    if document is None:
        raise HTTPException(status_code=404, detail="Custom food not found")
    return _serialize_custom_food(document)


def update_custom_food(
    database: Database,
    user_id: str,
    food_id: str,
    request: CustomFoodUpdateRequest,
) -> CustomFoodResponse:
    if not ObjectId.is_valid(food_id):
        raise HTTPException(status_code=422, detail="food_id must be a valid id")
    updated = database["user_custom_foods"].find_one_and_update(
        {"_id": ObjectId(food_id), "user_id": user_id},
        {"$set": {**request.model_dump(exclude_unset=True), "updated_at": _utc_now()}},
        return_document=ReturnDocument.AFTER,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="Custom food not found")
    return _serialize_custom_food(updated)


def delete_custom_food(database: Database, user_id: str, food_id: str) -> None:
    if not ObjectId.is_valid(food_id):
        raise HTTPException(status_code=422, detail="food_id must be a valid id")
    food_key = str(ObjectId(food_id))
    result = database["user_custom_foods"].delete_one({
        "_id": ObjectId(food_id),
        "user_id": user_id,
    })
    if result.deleted_count == 0:
        raise HTTPException(status_code=404, detail="Custom food not found")
    database["user_favorites"].delete_many({
        "user_id": user_id,
        "food_type": "custom_food",
        "food_id": food_key,
    })


def _favorite_document_response(database: Database, user_id: str, document: dict) -> FavoriteResponse | None:
    food_type = document["food_type"]
    food_id = document["food_id"]
    if food_type == "custom_food":
        custom_food = database["user_custom_foods"].find_one({
            "_id": ObjectId(food_id),
            "user_id": user_id,
        }) if ObjectId.is_valid(food_id) else None
        if custom_food is None:
            return None
        return FavoriteResponse(
            id=str(document["_id"]),
            food_type=food_type,
            food_id=food_id,
            name=custom_food["name"],
            nutrition=CustomFoodNutrition.model_validate(custom_food["nutrition"]),
            serving_size=custom_food["serving_size"],
            serving_unit=custom_food["serving_unit"],
            description=custom_food.get("description"),
            created_at=document["created_at"],
        )
    if food_type == "sample_preset":
        preset = PRESETS_BY_ID.get(food_id)
        if preset is None:
            return None
        return FavoriteResponse(
            id=str(document["_id"]),
            food_type=food_type,
            food_id=food_id,
            name=preset.name,
            nutrition=CustomFoodNutrition.model_validate({
                "calories": preset.calories,
                "protein": preset.protein,
                "carbs": preset.carbs,
                "fats": preset.fats,
                "fiber": preset.fiber,
            }),
            created_at=document["created_at"],
        )
    if food_type != "usda_food_data_central":
        return None
    return FavoriteResponse(
        id=str(document["_id"]),
        food_type=food_type,
        food_id=food_id,
        name=document["name"],
        nutrition=CustomFoodNutrition.model_validate(document["nutrition"]),
        serving=document.get("serving"),
        created_at=document["created_at"],
    )


def list_favorites(database: Database, user_id: str) -> list[FavoriteResponse]:
    items = []
    for document in database["user_favorites"].find({"user_id": user_id}).sort("created_at", -1):
        favorite = _favorite_document_response(database, user_id, document)
        if favorite is not None:
            items.append(favorite)
        else:
            database["user_favorites"].delete_one({
                "_id": document["_id"],
                "user_id": user_id,
            })
    return items


def add_favorite(
    database: Database,
    user_id: str,
    request: FavoriteCreateRequest,
) -> FavoriteResponse:
    if request.food_type == "custom_food":
        custom_food = database["user_custom_foods"].find_one({
            "_id": ObjectId(request.food_id),
            "user_id": user_id,
        })
        if custom_food is None:
            raise HTTPException(status_code=404, detail="Custom food not found")
    elif request.food_type == "sample_preset" and request.food_id not in PRESETS_BY_ID:
        raise HTTPException(status_code=404, detail="Food preset not found")

    food_id = (
        str(ObjectId(request.food_id))
        if request.food_type == "custom_food"
        else request.food_id
    )
    key = {"user_id": user_id, "food_type": request.food_type, "food_id": food_id}
    existing = database["user_favorites"].find_one(key)
    if existing:
        response = _favorite_document_response(database, user_id, existing)
        if response is not None:
            return response

    document = {"_id": ObjectId(), **key, "created_at": _utc_now()}
    if request.food_type == "usda_food_data_central":
        document.update({
            "name": request.name,
            "nutrition": request.nutrition.model_dump(),
            "serving": request.serving.model_dump(),
        })
    try:
        database["user_favorites"].insert_one(document)
    except DuplicateKeyError:
        # The unique owner/type/food index handles concurrent favorite clicks.
        existing = database["user_favorites"].find_one(key)
        if existing is None:
            raise
        document = existing
    response = _favorite_document_response(database, user_id, document)
    if response is None:
        raise HTTPException(status_code=404, detail="Favorite food not found")
    return response


def remove_favorite(database: Database, user_id: str, favorite_id: str) -> None:
    if not ObjectId.is_valid(favorite_id):
        raise HTTPException(status_code=422, detail="favorite_id must be a valid id")
    result = database["user_favorites"].delete_one({
        "_id": ObjectId(favorite_id),
        "user_id": user_id,
    })
    if result.deleted_count == 0:
        raise HTTPException(status_code=404, detail="Favorite not found")


def log_favorite(
    database: Database,
    user_id: str,
    favorite_id: str,
    request: FavoriteLogRequest,
):
    if not ObjectId.is_valid(favorite_id):
        raise HTTPException(status_code=422, detail="favorite_id must be a valid id")
    favorite = database["user_favorites"].find_one({
        "_id": ObjectId(favorite_id),
        "user_id": user_id,
    })
    if favorite is None:
        raise HTTPException(status_code=404, detail="Favorite not found")
    if _favorite_document_response(database, user_id, favorite) is None:
        database["user_favorites"].delete_one({
            "_id": favorite["_id"],
            "user_id": user_id,
        })
        raise HTTPException(status_code=404, detail="Favorite food not found")
    options = {"meal_slot": request.meal_slot, "consumed_at": request.consumed_at}
    if favorite["food_type"] == "custom_food":
        meal_request = MealCreateRequest(custom_food_id=favorite["food_id"], **options)
    elif favorite["food_type"] == "sample_preset":
        meal_request = MealCreateRequest(preset_id=favorite["food_id"], **options)
    elif favorite["food_type"] == "usda_food_data_central":
        meal_request = MealCreateRequest(
            name=favorite["name"],
            nutrition=NutritionValues.model_validate(favorite["nutrition"]),
            data_source="usda_food_data_central",
            fdc_id=int(favorite["food_id"]),
            serving=favorite["serving"],
            **options,
        )
    else:
        raise HTTPException(status_code=404, detail="Favorite food not found")
    return create_meal(database, meal_request, user_id)
