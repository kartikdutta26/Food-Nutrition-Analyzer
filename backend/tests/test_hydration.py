from datetime import UTC, datetime

import pytest
from bson import ObjectId

from tests.conftest import TEST_USER_ID


OTHER_USER_ID = "22222222-2222-4222-8222-222222222222"


def test_hydration_crud_and_daily_totals(authenticated_client, database):
    profile = authenticated_client.patch("/api/profile", json={"water_liters": 2.0})
    assert profile.status_code == 200

    first = authenticated_client.post("/api/hydration", json={
        "amount_ml": 250,
        "consumed_at": "2026-11-03T08:00:00-05:00",
    })
    second = authenticated_client.post("/api/hydration", json={
        "amount_ml": 500,
        "consumed_at": "2026-11-03T15:00:00Z",
    })
    assert first.status_code == second.status_code == 201
    assert first.json()["hydration_day"] == "2026-11-03"
    assert first.json()["consumed_at"] == "2026-11-03T13:00:00Z"

    daily = authenticated_client.get("/api/hydration", params={"date": "2026-11-03"})
    assert daily.status_code == 200
    assert daily.json()["intake_count"] == 2
    assert daily.json()["total_ml"] == 750
    assert daily.json()["target_ml"] == 2000
    assert daily.json()["progress_percent"] == 37.5

    updated = authenticated_client.patch(
        f"/api/hydration/{first.json()['id']}",
        json={"amount_ml": 300, "consumed_at": "2026-11-04T01:00:00-05:00"},
    )
    assert updated.status_code == 200
    assert updated.json()["amount_ml"] == 300
    assert updated.json()["hydration_day"] == "2026-11-04"
    assert authenticated_client.get("/api/hydration", params={"date": "2026-11-03"}).json()["total_ml"] == 500
    assert authenticated_client.get("/api/hydration", params={"date": "2026-11-04"}).json()["total_ml"] == 300

    deleted = authenticated_client.delete(f"/api/hydration/{second.json()['id']}")
    assert deleted.status_code == 204
    assert authenticated_client.get("/api/hydration", params={"date": "2026-11-03"}).json()["intake_count"] == 0


def test_hydration_requires_authentication(client):
    assert client.post("/api/hydration", json={"amount_ml": 250}).status_code == 401
    assert client.get("/api/hydration", params={"date": "2026-11-03"}).status_code == 401
    assert client.patch(f"/api/hydration/{ObjectId()}", json={"amount_ml": 300}).status_code == 401
    assert client.delete(f"/api/hydration/{ObjectId()}").status_code == 401


@pytest.mark.parametrize("method", ["patch", "delete"])
def test_hydration_cannot_read_or_modify_another_users_entry(authenticated_client, database, method):
    entry_id = ObjectId()
    database["user_hydration"].insert_one({
        "_id": entry_id,
        "user_id": OTHER_USER_ID,
        "amount_ml": 600,
        "consumed_at": datetime(2026, 11, 3, 12, tzinfo=UTC),
        "hydration_day": "2026-11-03",
    })

    if method == "patch":
        response = authenticated_client.patch(f"/api/hydration/{entry_id}", json={"amount_ml": 1000})
    else:
        response = authenticated_client.delete(f"/api/hydration/{entry_id}")

    assert response.status_code == 404
    assert database["user_hydration"].documents[0]["amount_ml"] == 600


def test_hydration_history_is_user_and_date_scoped(authenticated_client, database):
    for user_id, day, amount in [
        (TEST_USER_ID, "2026-11-03", 250),
        (TEST_USER_ID, "2026-11-04", 400),
        (OTHER_USER_ID, "2026-11-03", 1000),
    ]:
        database["user_hydration"].insert_one({
            "_id": ObjectId(),
            "user_id": user_id,
            "amount_ml": amount,
            "consumed_at": datetime.fromisoformat(f"{day}T09:00:00+00:00"),
            "hydration_day": day,
        })

    response = authenticated_client.get("/api/hydration", params={"date": "2026-11-03"})
    assert response.status_code == 200
    assert response.json()["total_ml"] == 250
    assert response.json()["intake_count"] == 1


def test_hydration_empty_state_and_missing_target(authenticated_client):
    response = authenticated_client.get("/api/hydration", params={"date": "2026-11-03"})
    assert response.status_code == 200
    assert response.json() == {
        "date": "2026-11-03",
        "items": [],
        "intake_count": 0,
        "total_ml": 0,
        "target_ml": None,
        "progress_percent": None,
    }


@pytest.mark.parametrize("payload", [
    {},
    {"amount_ml": 0},
    {"amount_ml": -1},
    {"amount_ml": 10001},
    {"amount_ml": "NaN"},
    {"amount_ml": 250, "consumed_at": "not-a-date"},
    {"amount_ml": 250, "user_id": OTHER_USER_ID},
])
def test_hydration_create_validates_amount_date_and_protected_fields(authenticated_client, payload):
    assert authenticated_client.post("/api/hydration", json=payload).status_code == 422


@pytest.mark.parametrize("payload", [{}, {"amount_ml": None}, {"consumed_at": None}, {"amount_ml": 0}])
def test_hydration_update_requires_valid_non_null_changes(authenticated_client, payload):
    created = authenticated_client.post("/api/hydration", json={"amount_ml": 250}).json()
    assert authenticated_client.patch(f"/api/hydration/{created['id']}", json=payload).status_code == 422


def test_hydration_rejects_invalid_ids_and_dates(authenticated_client):
    assert authenticated_client.patch("/api/hydration/invalid", json={"amount_ml": 300}).status_code == 422
    assert authenticated_client.delete("/api/hydration/invalid").status_code == 422
    assert authenticated_client.get("/api/hydration", params={"date": "tomorrow"}).status_code == 422


def test_hydration_index_is_created(database):
    from app.database import initialize_database

    initialize_database(database)
    indexes = database["user_hydration"].indexes
    assert indexes == [{
        "keys": [("user_id", 1), ("hydration_day", 1), ("consumed_at", -1)],
        "name": "user_hydration_user_day_consumed_at",
    }]
