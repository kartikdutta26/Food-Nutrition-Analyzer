from typing import Any

from fastapi import Request
from pymongo import ASCENDING
from pymongo.database import Database


def get_database(request: Request) -> Database[Any]:
    """FastAPI dependency for the database attached during application startup."""

    database = getattr(request.app.state, "database", None)
    if database is None:
        raise RuntimeError("MongoDB database is not initialized")
    return database


def initialize_database(database: Database[Any]) -> None:
    """Create indexes only for the new user-owned collections."""

    database["user_profiles"].create_index(
        [("user_id", ASCENDING)],
        unique=True,
        name="user_profiles_user_id_unique",
    )
    database["user_meals"].create_index(
        [("user_id", ASCENDING), ("meal_day", ASCENDING), ("consumed_at", -1)],
        name="user_meals_user_day_consumed_at",
    )
    database["user_meals"].create_index(
        [("user_id", ASCENDING), ("consumed_at", -1)],
        name="user_meals_user_consumed_at",
    )
    database["user_hydration"].create_index(
        [("user_id", ASCENDING), ("hydration_day", ASCENDING), ("consumed_at", -1)],
        name="user_hydration_user_day_consumed_at",
    )
    database["user_meals"].create_index(
        [("photo_id", ASCENDING)],
        unique=True,
        sparse=True,
        name="user_meals_photo_id_unique",
    )
    database["user_photos"].create_index(
        [("user_id", ASCENDING), ("created_at", -1)],
        name="user_photos_user_created_at",
    )
    database["user_photos"].create_index(
        [("gridfs_id", ASCENDING)],
        unique=True,
        name="user_photos_gridfs_id_unique",
    )
    database["user_custom_foods"].create_index(
        [("user_id", ASCENDING), ("created_at", -1)],
        name="user_custom_foods_user_created_at",
    )
    database["user_favorites"].create_index(
        [("user_id", ASCENDING), ("food_type", ASCENDING), ("food_id", ASCENDING)],
        unique=True,
        name="user_favorites_user_food_unique",
    )
    database["user_favorites"].create_index(
        [("user_id", ASCENDING), ("created_at", -1)],
        name="user_favorites_user_created_at",
    )
    database["agentic_workflows"].create_index(
        [("owner_id", ASCENDING), ("expires_at", ASCENDING)],
        name="agentic_workflows_owner_expiry",
    )
    database["agentic_workflows"].create_index(
        [("expires_at", ASCENDING)],
        expireAfterSeconds=0,
        name="agentic_workflows_expiry_ttl",
    )
    database["agentic_sessions"].create_index(
        [("owner_id", ASCENDING), ("expires_at", ASCENDING)],
        name="agentic_sessions_owner_expiry",
    )
    database["agentic_sessions"].create_index(
        [("expires_at", ASCENDING)],
        expireAfterSeconds=0,
        name="agentic_sessions_expiry_ttl",
    )
    database["agentic_session_locks"].create_index(
        [("expires_at", ASCENDING)],
        expireAfterSeconds=0,
        name="agentic_session_locks_expiry_ttl",
    )
