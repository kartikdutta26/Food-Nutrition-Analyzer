from datetime import UTC, datetime

import pytest
from bson import ObjectId

from tests.conftest import TEST_USER_ID


OTHER_USER_ID = "22222222-2222-4222-8222-222222222222"
BASE_MEAL = {
    "name": "Homemade soup",
    "meal_slot": "Lunch",
    "consumed_at": "2026-11-03T12:30:00Z",
    "nutrition": {
        "calories": 180,
        "protein": 8,
        "carbs": 24,
        "fats": 5,
        "fiber": 3,
    },
}


def _create_meal(client, payload=None):
    response = client.post("/api/meals", json=payload or BASE_MEAL)
    assert response.status_code == 201
    return response.json()


def _seed_meal(database, user_id, *, data_source="user_provided"):
    meal_id = ObjectId()
    consumed_at = datetime(2026, 11, 3, 12, 30, tzinfo=UTC)
    database["user_meals"].insert_one({
        "_id": meal_id,
        "user_id": user_id,
        "preset_id": None,
        "name": "Other account meal",
        "meal_slot": "Lunch",
        "consumed_at": consumed_at,
        "meal_day": "2026-11-03",
        "nutrition": {
            "calories": 250,
            "protein": 10,
            "carbs": 30,
            "fats": 8,
            "fiber": 4,
        },
        "data_source": data_source,
        "fdc_id": None,
        "serving": None,
    })
    return meal_id


def test_get_one_meal_returns_the_authenticated_users_saved_record(authenticated_client):
    created = _create_meal(authenticated_client)

    response = authenticated_client.get(f"/api/meals/{created['id']}")

    assert response.status_code == 200
    assert response.json()["id"] == created["id"]
    assert response.json()["name"] == "Homemade soup"
    assert response.json()["nutrition"] == created["nutrition"]


def test_get_one_meal_returns_404_when_missing_or_owned_by_another_user(
    authenticated_client,
    database,
):
    foreign_id = _seed_meal(database, OTHER_USER_ID)

    missing = authenticated_client.get(f"/api/meals/{ObjectId()}")
    foreign = authenticated_client.get(f"/api/meals/{foreign_id}")

    assert missing.status_code == 404
    assert foreign.status_code == 404
    assert missing.json() == foreign.json() == {"detail": "Meal not found"}


@pytest.mark.parametrize("method", ["get", "patch"])
def test_individual_meal_routes_require_authentication(client, method):
    meal_url = f"/api/meals/{ObjectId()}"
    if method == "get":
        response = client.get(meal_url)
    else:
        response = client.patch(meal_url, json={"name": "Unauthorized"})

    assert response.status_code == 401


def test_partial_update_preserves_fields_not_supplied(authenticated_client, database):
    created = _create_meal(authenticated_client)
    original = database["user_meals"].documents[0].copy()

    response = authenticated_client.patch(
        f"/api/meals/{created['id']}",
        json={"meal_slot": "dinner"},
    )

    assert response.status_code == 200
    updated = response.json()
    assert updated["meal_slot"] == "Dinner"
    assert updated["name"] == created["name"]
    assert updated["consumed_at"] == created["consumed_at"]
    assert updated["nutrition"] == created["nutrition"]
    stored = database["user_meals"].documents[0]
    assert stored["user_id"] == original["user_id"] == TEST_USER_ID
    assert stored["data_source"] == original["data_source"] == "user_provided"
    assert stored["meal_day"] == original["meal_day"]


def test_update_multiple_fields_recalculates_day_and_daily_totals(
    authenticated_client,
    database,
):
    created = _create_meal(authenticated_client)

    response = authenticated_client.patch(
        f"/api/meals/{created['id']}",
        json={
            "name": "Updated soup",
            "meal_slot": "Snack",
            "consumed_at": "2026-11-04T01:15:00-05:00",
            "nutrition": {
                "calories": 210,
                "protein": 9,
                "carbs": 26,
                "fats": 6,
                "fiber": 4,
            },
        },
    )

    assert response.status_code == 200
    updated = response.json()
    assert updated["name"] == "Updated soup"
    assert updated["meal_slot"] == "Snack"
    assert updated["meal_day"] == "2026-11-04"
    assert updated["nutrition"]["calories"] == 210
    stored = database["user_meals"].documents[0]
    assert stored["user_id"] == TEST_USER_ID
    assert stored["data_source"] == "user_provided"
    assert stored["meal_day"] == "2026-11-04"

    old_day = authenticated_client.get(
        "/api/nutrition/daily",
        params={"date": "2026-11-03"},
    )
    new_day = authenticated_client.get(
        "/api/nutrition/daily",
        params={"date": "2026-11-04"},
    )
    assert old_day.json()["meal_count"] == 0
    assert new_day.json()["meal_count"] == 1
    assert new_day.json()["totals"]["calories"] == 210


def test_update_returns_404_for_missing_or_foreign_meals(authenticated_client, database):
    foreign_id = _seed_meal(database, OTHER_USER_ID)
    patch = {"name": "Must not update another account"}

    missing = authenticated_client.patch(f"/api/meals/{ObjectId()}", json=patch)
    foreign = authenticated_client.patch(f"/api/meals/{foreign_id}", json=patch)

    assert missing.status_code == 404
    assert foreign.status_code == 404
    assert missing.json() == foreign.json() == {"detail": "Meal not found"}
    assert database["user_meals"].documents[0]["name"] == "Other account meal"


@pytest.mark.parametrize(
    "protected_field",
    ["id", "_id", "user_id", "data_source", "preset_id", "fdc_id", "serving", "meal_day"],
)
def test_update_rejects_protected_and_unsupported_fields(authenticated_client, protected_field):
    created = _create_meal(authenticated_client)

    response = authenticated_client.patch(
        f"/api/meals/{created['id']}",
        json={protected_field: "caller-value"},
    )

    assert response.status_code == 422


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"name": "   "},
        {"name": None},
        {"meal_slot": "Brunch"},
        {"consumed_at": "tomorrow afternoon"},
        {"nutrition": {"calories": -1, "protein": 1, "carbs": 1, "fats": 1}},
        {"nutrition": {"calories": 1, "protein": 1, "carbs": 1}},
    ],
)
def test_update_validates_all_supported_values(authenticated_client, payload):
    created = _create_meal(authenticated_client)

    response = authenticated_client.patch(f"/api/meals/{created['id']}", json=payload)

    assert response.status_code == 422


@pytest.mark.parametrize("method", ["get", "patch"])
def test_individual_meal_routes_reject_invalid_ids(authenticated_client, method):
    if method == "get":
        response = authenticated_client.get("/api/meals/not-a-valid-id")
    else:
        response = authenticated_client.patch("/api/meals/not-a-valid-id", json={})

    assert response.status_code == 422


def test_update_cannot_edit_preset_or_usda_nutrition(authenticated_client, database):
    foreign_fields = {"data_source": "usda_food_data_central"}
    usda_meal = _seed_meal(database, TEST_USER_ID, data_source="usda_food_data_central")

    response = authenticated_client.patch(
        f"/api/meals/{usda_meal}",
        json={"nutrition": BASE_MEAL["nutrition"]},
    )

    assert response.status_code == 422
    assert response.json()["detail"] == "Nutrition values can only be edited for user-provided meals"
    assert database["user_meals"].documents[0]["data_source"] == foreign_fields["data_source"]


def test_existing_meal_create_list_and_delete_operations_remain_available(authenticated_client):
    created = _create_meal(authenticated_client)
    listed = authenticated_client.get("/api/meals")
    deleted = authenticated_client.delete(f"/api/meals/{created['id']}")

    assert listed.status_code == 200
    assert listed.json()["items"][0]["id"] == created["id"]
    assert deleted.status_code == 204


def test_log_again_creates_a_new_owned_record_and_preserves_original(authenticated_client, database):
    original = _create_meal(authenticated_client)
    database["user_meals"].documents[0]["photo_id"] = "aaaaaaaaaaaaaaaaaaaaaaaa"
    original["photo_id"] = "aaaaaaaaaaaaaaaaaaaaaaaa"
    original_before = database["user_meals"].documents[0].copy()

    reused = authenticated_client.post(
        f"/api/meals/{original['id']}/log-again",
        json={"meal_slot": "Dinner", "consumed_at": "2026-11-04T18:30:00Z"},
    )

    assert reused.status_code == 201
    assert reused.json()["id"] != original["id"]
    assert reused.json()["meal_slot"] == "Dinner"
    assert reused.json()["meal_day"] == "2026-11-04"
    assert reused.json()["name"] == original["name"]
    assert reused.json()["nutrition"] == original["nutrition"]
    assert reused.json().get("photo_id") is None
    assert database["user_meals"].documents[0] == original_before
    assert len(database["user_meals"].documents) == 2
    assert all(meal["user_id"] == TEST_USER_ID for meal in database["user_meals"].documents)
    daily = authenticated_client.get("/api/nutrition/daily", params={"date": "2026-11-04"}).json()
    assert daily["meal_count"] == 1
    assert daily["totals"]["calories"] == original["nutrition"]["calories"]


def test_log_again_rejects_foreign_meal_and_invalid_request(authenticated_client, database):
    foreign_id = _seed_meal(database, OTHER_USER_ID)
    foreign = authenticated_client.post(f"/api/meals/{foreign_id}/log-again", json={"meal_slot": "Lunch"})
    invalid = authenticated_client.post(f"/api/meals/{ObjectId()}/log-again", json={"meal_slot": "Brunch"})
    assert foreign.status_code == 404
    assert foreign.json()["detail"] == "Meal not found"
    assert invalid.status_code == 422
