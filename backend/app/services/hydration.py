from datetime import UTC, date, datetime

from bson import ObjectId
from fastapi import HTTPException
from pymongo import ReturnDocument
from pymongo.database import Database

from app.schemas.hydration import (
    HydrationCreateRequest,
    HydrationDayResponse,
    HydrationEntry,
    HydrationUpdateRequest,
)
from app.services.profile import get_profile


def _utc_datetime(value: datetime | None = None) -> datetime:
    result = value or datetime.now(UTC)
    if result.tzinfo is None:
        result = result.replace(tzinfo=UTC)
    return result.astimezone(UTC)


def _serialize(document: dict) -> HydrationEntry:
    consumed_at = _utc_datetime(document["consumed_at"])
    return HydrationEntry(
        id=str(document["_id"]),
        amount_ml=document["amount_ml"],
        consumed_at=consumed_at,
        hydration_day=date.fromisoformat(document["hydration_day"]),
    )


def create_hydration(
    database: Database,
    request: HydrationCreateRequest,
    user_id: str,
) -> HydrationEntry:
    consumed_at = _utc_datetime(request.consumed_at)
    document = {
        "_id": ObjectId(),
        "user_id": user_id,
        "amount_ml": request.amount_ml,
        "consumed_at": consumed_at,
        "hydration_day": consumed_at.date().isoformat(),
    }
    database["user_hydration"].insert_one(document)
    return _serialize(document)


def list_hydration_for_day(
    database: Database,
    user_id: str,
    hydration_day: date,
) -> HydrationDayResponse:
    documents = list(database["user_hydration"].find({
        "user_id": user_id,
        "hydration_day": hydration_day.isoformat(),
    }).sort("consumed_at", -1))
    items = [_serialize(document) for document in documents]
    total_ml = sum(entry.amount_ml for entry in items)
    water_liters = get_profile(database, user_id).water_liters
    target_ml = round(water_liters * 1000, 1) if water_liters and water_liters > 0 else None
    return HydrationDayResponse(
        date=hydration_day,
        items=items,
        intake_count=len(items),
        total_ml=round(total_ml, 1),
        target_ml=target_ml,
        progress_percent=round(total_ml / target_ml * 100, 1) if target_ml else None,
    )


def update_hydration(
    database: Database,
    request: HydrationUpdateRequest,
    user_id: str,
    entry_id: str,
) -> HydrationEntry:
    if not ObjectId.is_valid(entry_id):
        raise HTTPException(status_code=422, detail="entry_id must be a valid id")
    query = {"_id": ObjectId(entry_id), "user_id": user_id}
    updates = request.model_dump(exclude_unset=True)
    if "consumed_at" in updates:
        consumed_at = _utc_datetime(request.consumed_at)
        updates["consumed_at"] = consumed_at
        updates["hydration_day"] = consumed_at.date().isoformat()
    updated = database["user_hydration"].find_one_and_update(
        query,
        {"$set": updates},
        return_document=ReturnDocument.AFTER,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="Water entry not found")
    return _serialize(updated)


def delete_hydration(database: Database, user_id: str, entry_id: str) -> None:
    if not ObjectId.is_valid(entry_id):
        raise HTTPException(status_code=422, detail="entry_id must be a valid id")
    result = database["user_hydration"].delete_one({
        "_id": ObjectId(entry_id),
        "user_id": user_id,
    })
    if result.deleted_count == 0:
        raise HTTPException(status_code=404, detail="Water entry not found")
