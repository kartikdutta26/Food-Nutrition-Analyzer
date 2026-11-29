from datetime import UTC, date, datetime, timedelta

from bson import ObjectId
from fastapi import HTTPException
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError
from pymongo.database import Database

from app.schemas.nutrition import (
    DailyNutritionResponse,
    DailyNutritionTrendDay,
    MealCreateRequest,
    MealListResponse,
    MealResponse,
    MealUpdateRequest,
    NutritionTrendsResponse,
    NutritionValues,
)
from app.schemas.saved_foods import MealReuseRequest
from app.services.food_analysis import PRESETS_BY_ID
from app.services.photos import parse_photo_id


def _utc_datetime(value: datetime | None = None) -> datetime:
    result = value or datetime.now(UTC)
    if result.tzinfo is None:
        result = result.replace(tzinfo=UTC)
    return result.astimezone(UTC)


def _serialize_meal(document: dict) -> MealResponse:
    consumed_at = _utc_datetime(document["consumed_at"])
    return MealResponse(
        id=str(document["_id"]),
        preset_id=document.get("preset_id"),
        fdc_id=document.get("fdc_id"),
        name=document["name"],
        meal_slot=document["meal_slot"],
        consumed_at=consumed_at,
        meal_day=date.fromisoformat(document["meal_day"]),
        nutrition=document["nutrition"],
        data_source=document["data_source"],
        serving=document.get("serving"),
        photo_id=document.get("photo_id"),
        custom_food_id=(
            str(document["custom_food_id"]) if document.get("custom_food_id") else None
        ),
        custom_serving=document.get("custom_serving"),
        micronutrients=document.get("micronutrients"),
    )


def create_meal(
    database: Database,
    request: MealCreateRequest,
    user_id: str,
) -> MealResponse:
    preset_id = request.preset_id
    custom_food_id = None
    custom_serving = None
    micronutrients = None
    if request.custom_food_id:
        if not ObjectId.is_valid(request.custom_food_id):
            raise HTTPException(status_code=422, detail="custom_food_id must be a valid id")
        custom_food_object_id = ObjectId(request.custom_food_id)
        custom_food = database["user_custom_foods"].find_one({
            "_id": custom_food_object_id,
            "user_id": user_id,
        })
        if custom_food is None:
            raise HTTPException(status_code=404, detail="Custom food not found")
        name = custom_food["name"]
        stored_nutrition = custom_food["nutrition"]
        nutrition = {key: stored_nutrition.get(key) for key in (
            "calories", "protein", "carbs", "fats", "fiber"
        )}
        micronutrients = stored_nutrition.get("micronutrients")
        custom_food_id = custom_food_object_id
        custom_serving = {
            "size": custom_food["serving_size"],
            "unit": custom_food["serving_unit"],
        }
        data_source = "custom_food"
        fdc_id = None
        serving = None
    elif preset_id:
        preset = PRESETS_BY_ID.get(preset_id)
        if preset is None:
            raise HTTPException(status_code=404, detail="Unsupported food preset")
        name = preset.name
        nutrition = {
            "calories": preset.calories,
            "protein": preset.protein,
            "carbs": preset.carbs,
            "fats": preset.fats,
            "fiber": preset.fiber,
        }
        data_source = "sample_preset"
        fdc_id = None
        serving = None
    else:
        name = request.name
        nutrition = request.nutrition.model_dump()
        data_source = request.data_source
        fdc_id = request.fdc_id
        serving = request.serving.model_dump() if request.serving else None

    photo_id = None
    if request.photo_id:
        photo_object_id = parse_photo_id(request.photo_id)
        photo = database["user_photos"].find_one({
            "_id": photo_object_id,
            "user_id": user_id,
        })
        if photo is None:
            raise HTTPException(status_code=404, detail="Food image not found")
        photo_id = str(photo_object_id)
        if database["user_meals"].find_one({"user_id": user_id, "photo_id": photo_id}):
            raise HTTPException(
                status_code=409,
                detail="Food image is already associated with a meal",
            )

    consumed_at = _utc_datetime(request.consumed_at)
    document = {
        "_id": ObjectId(),
        "user_id": user_id,
        "preset_id": preset_id,
        "name": name,
        "meal_slot": request.meal_slot,
        "consumed_at": consumed_at,
        "meal_day": consumed_at.date().isoformat(),
        "nutrition": nutrition,
        "data_source": data_source,
        "fdc_id": fdc_id,
        "serving": serving,
    }
    if custom_food_id is not None:
        document["custom_food_id"] = custom_food_id
        document["custom_serving"] = custom_serving
    if micronutrients is not None:
        document["micronutrients"] = micronutrients
    if photo_id:
        document["photo_id"] = photo_id
    try:
        database["user_meals"].insert_one(document)
    except DuplicateKeyError:
        raise HTTPException(
            status_code=409,
            detail="Food image is already associated with a meal",
        ) from None
    return _serialize_meal(document)


def list_meals(
    database: Database,
    user_id: str,
    meal_day: date | None,
    limit: int,
) -> MealListResponse:
    query = {"user_id": user_id}
    if meal_day:
        query["meal_day"] = meal_day.isoformat()
    cursor = database["user_meals"].find(query).sort("consumed_at", -1).limit(limit)
    items = [_serialize_meal(document) for document in cursor]
    return MealListResponse(items=items, count=len(items))


def get_meal(database: Database, user_id: str, meal_id: str) -> MealResponse:
    if not ObjectId.is_valid(meal_id):
        raise HTTPException(status_code=422, detail="meal_id must be a valid id")
    document = database["user_meals"].find_one({
        "_id": ObjectId(meal_id),
        "user_id": user_id,
    })
    if document is None:
        raise HTTPException(status_code=404, detail="Meal not found")
    return _serialize_meal(document)


def update_meal(
    database: Database,
    request: MealUpdateRequest,
    user_id: str,
    meal_id: str,
) -> MealResponse:
    if not ObjectId.is_valid(meal_id):
        raise HTTPException(status_code=422, detail="meal_id must be a valid id")

    collection = database["user_meals"]
    query = {"_id": ObjectId(meal_id), "user_id": user_id}
    update_values = request.model_dump(exclude_unset=True)

    if "nutrition" in update_values:
        existing = collection.find_one(query)
        if existing is None:
            raise HTTPException(status_code=404, detail="Meal not found")
        if existing.get("data_source") != "user_provided":
            raise HTTPException(
                status_code=422,
                detail="Nutrition values can only be edited for user-provided meals",
            )
        # The source is immutable to callers, and repeated in the atomic query
        # so a concurrent change cannot make this edit target another source.
        query["data_source"] = "user_provided"
        update_values["nutrition"] = request.nutrition.model_dump()

    if "consumed_at" in update_values:
        consumed_at = _utc_datetime(request.consumed_at)
        update_values["consumed_at"] = consumed_at
        update_values["meal_day"] = consumed_at.date().isoformat()

    updated = collection.find_one_and_update(
        query,
        {"$set": update_values},
        return_document=ReturnDocument.AFTER,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="Meal not found")
    return _serialize_meal(updated)


def delete_meal(database: Database, user_id: str, meal_id: str) -> None:
    if not ObjectId.is_valid(meal_id):
        raise HTTPException(status_code=422, detail="meal_id must be a valid id")
    result = database["user_meals"].delete_one({"_id": ObjectId(meal_id), "user_id": user_id})
    if result.deleted_count == 0:
        raise HTTPException(status_code=404, detail="Meal not found")


def reuse_meal(
    database: Database,
    user_id: str,
    meal_id: str,
    request: MealReuseRequest,
) -> MealResponse:
    if not ObjectId.is_valid(meal_id):
        raise HTTPException(status_code=422, detail="meal_id must be a valid id")
    source = database["user_meals"].find_one({
        "_id": ObjectId(meal_id),
        "user_id": user_id,
    })
    if source is None:
        raise HTTPException(status_code=404, detail="Meal not found")

    consumed_at = _utc_datetime(request.consumed_at)
    document = {
        "_id": ObjectId(),
        "user_id": user_id,
        "preset_id": source.get("preset_id"),
        "name": source["name"],
        "meal_slot": request.meal_slot,
        "consumed_at": consumed_at,
        "meal_day": consumed_at.date().isoformat(),
        "nutrition": source["nutrition"],
        "data_source": source["data_source"],
        "fdc_id": source.get("fdc_id"),
        "serving": source.get("serving"),
    }
    for field in ("custom_serving", "micronutrients"):
        if field in source:
            document[field] = source[field]
    # A reused log is an independent record. Uploaded photos are one-to-one with
    # their original meal and are deliberately not copied to the new entry.
    source_custom_id = source.get("custom_food_id")
    if source_custom_id and database["user_custom_foods"].find_one({
        "_id": source_custom_id,
        "user_id": user_id,
    }):
        document["custom_food_id"] = source_custom_id
    database["user_meals"].insert_one(document)
    return _serialize_meal(document)


def daily_nutrition(
    database: Database,
    user_id: str,
    meal_day: date,
) -> DailyNutritionResponse:
    documents = database["user_meals"].find({
        "user_id": user_id,
        "meal_day": meal_day.isoformat(),
    })
    totals = {"calories": 0.0, "protein": 0.0, "carbs": 0.0, "fats": 0.0, "fiber": 0.0}
    meal_count = 0
    fiber_is_complete = True
    for document in documents:
        meal_count += 1
        for nutrient in totals:
            value = document["nutrition"].get(nutrient)
            if nutrient == "fiber" and value is None:
                fiber_is_complete = False
            elif value is not None:
                totals[nutrient] += float(value)
    if not fiber_is_complete:
        totals["fiber"] = None
    return DailyNutritionResponse(
        date=meal_day,
        meal_count=meal_count,
        totals=NutritionValues(**totals),
    )


def nutrition_trends(
    database: Database,
    user_id: str,
    start_date: date,
    end_date: date,
) -> NutritionTrendsResponse:
    if start_date > end_date:
        raise HTTPException(
            status_code=422,
            detail="'start_date' must be on or before 'end_date'",
        )
    days_count = (end_date - start_date).days + 1
    if days_count > 90:
        raise HTTPException(
            status_code=422,
            detail="The requested trend window cannot exceed 90 days",
        )

    documents = database["user_meals"].find({
        "user_id": user_id,
        "meal_day": {
            "$gte": start_date.isoformat(),
            "$lte": end_date.isoformat(),
        },
    })

    meals_by_day: dict[str, list[dict]] = {}
    for doc in documents:
        day_str = doc.get("meal_day")
        if day_str:
            meals_by_day.setdefault(day_str, []).append(doc)

    daily_trends: list[DailyNutritionTrendDay] = []
    logged_days_count = 0
    total_period_calories = 0.0
    total_period_protein = 0.0
    total_period_carbs = 0.0
    total_period_fats = 0.0
    total_period_fiber = 0.0
    fiber_is_complete_overall = True

    current_date = start_date
    while current_date <= end_date:
        day_str = current_date.isoformat()
        day_meals = meals_by_day.get(day_str, [])
        if day_meals:
            logged_days_count += 1
            day_totals = {"calories": 0.0, "protein": 0.0, "carbs": 0.0, "fats": 0.0, "fiber": 0.0}
            day_fiber_complete = True
            for meal in day_meals:
                nutrition = meal.get("nutrition") or {}
                for nutrient in ("calories", "protein", "carbs", "fats"):
                    val = nutrition.get(nutrient, 0)
                    if val is not None:
                        day_totals[nutrient] += float(val)
                fiber_val = nutrition.get("fiber")
                if fiber_val is None:
                    day_fiber_complete = False
                else:
                    day_totals["fiber"] += float(fiber_val)

            total_period_calories += day_totals["calories"]
            total_period_protein += day_totals["protein"]
            total_period_carbs += day_totals["carbs"]
            total_period_fats += day_totals["fats"]

            if not day_fiber_complete:
                day_totals["fiber"] = None
                fiber_is_complete_overall = False
            else:
                total_period_fiber += day_totals["fiber"]

            daily_trends.append(DailyNutritionTrendDay(
                date=current_date,
                meal_count=len(day_meals),
                totals=NutritionValues(**day_totals),
                has_data=True,
            ))
        else:
            daily_trends.append(DailyNutritionTrendDay(
                date=current_date,
                meal_count=0,
                totals=NutritionValues(calories=0.0, protein=0.0, carbs=0.0, fats=0.0, fiber=0.0),
                has_data=False,
            ))
        current_date += timedelta(days=1)

    avg_calories = round(total_period_calories / days_count, 1)
    avg_protein = round(total_period_protein / days_count, 1)
    avg_carbs = round(total_period_carbs / days_count, 1)
    avg_fats = round(total_period_fats / days_count, 1)
    avg_fiber = round(total_period_fiber / days_count, 1) if fiber_is_complete_overall else None

    averages = NutritionValues(
        calories=avg_calories,
        protein=avg_protein,
        carbs=avg_carbs,
        fats=avg_fats,
        fiber=avg_fiber,
    )

    return NutritionTrendsResponse(
        start_date=start_date,
        end_date=end_date,
        days_count=days_count,
        logged_days_count=logged_days_count,
        daily_trends=daily_trends,
        averages=averages,
    )
