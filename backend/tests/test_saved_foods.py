from datetime import UTC, datetime

from bson import ObjectId
import pytest

from app.auth import AuthenticatedUser, get_current_user
from tests.conftest import TEST_USER_ID


OTHER_USER_ID = "22222222-2222-4222-8222-222222222222"
CUSTOM_FOOD = {
    "name": "Overnight oats",
    "description": "Oats with milk and berries",
    "serving_size": 250,
    "serving_unit": "g",
    "nutrition": {
        "calories": 320,
        "protein": 14,
        "carbs": 48,
        "fats": 8,
        "fiber": 7,
        "micronutrients": {"calcium_mg": 180, "iron_mg": 2.1},
    },
}


def _create_custom_food(client, payload=None):
    response = client.post("/api/custom-foods", json=payload or CUSTOM_FOOD)
    assert response.status_code == 201
    return response.json()


def test_custom_food_crud_is_scoped_to_the_authenticated_user(authenticated_client, database):
    created = _create_custom_food(authenticated_client)
    assert created["name"] == "Overnight oats"
    assert created["nutrition"]["micronutrients"]["calcium_mg"] == 180
    assert database["user_custom_foods"].documents[0]["user_id"] == TEST_USER_ID

    listed = authenticated_client.get("/api/custom-foods")
    retrieved = authenticated_client.get(f"/api/custom-foods/{created['id']}")
    updated = authenticated_client.patch(
        f"/api/custom-foods/{created['id']}",
        json={"name": "Berry overnight oats", "description": None},
    )

    assert listed.status_code == 200
    assert [food["id"] for food in listed.json()] == [created["id"]]
    assert retrieved.json()["id"] == created["id"]
    assert updated.status_code == 200
    assert updated.json()["name"] == "Berry overnight oats"
    assert updated.json()["description"] is None

    removed = authenticated_client.delete(f"/api/custom-foods/{created['id']}")
    assert removed.status_code == 204
    assert authenticated_client.get(f"/api/custom-foods/{created['id']}").status_code == 404


@pytest.mark.parametrize(
    "patch",
    [
        {"serving_size": 0},
        {"serving_size": -1},
        {"serving_unit": "  "},
        {"nutrition": {"calories": -1, "protein": 1, "carbs": 1, "fats": 1}},
        {"nutrition": {"calories": 1, "protein": 1, "carbs": 1, "fats": 1, "fiber": -1}},
        {"nutrition": {"calories": "Infinity", "protein": 1, "carbs": 1, "fats": 1}},
        {"nutrition": {"calories": 1, "protein": 1, "carbs": 1, "fats": 1, "micronutrients": {"sodium_mg": -1}}},
    ],
)
def test_custom_food_rejects_invalid_values(authenticated_client, patch):
    payload = {**CUSTOM_FOOD, **patch}
    if "nutrition" in patch:
        payload["nutrition"] = patch["nutrition"]
    response = authenticated_client.post("/api/custom-foods", json=payload)
    assert response.status_code == 422


def test_custom_food_patch_rejects_empty_and_negative_updates(authenticated_client):
    created = _create_custom_food(authenticated_client)
    empty = authenticated_client.patch(f"/api/custom-foods/{created['id']}", json={})
    negative = authenticated_client.patch(
        f"/api/custom-foods/{created['id']}",
        json={"nutrition": {"calories": -1, "protein": 1, "carbs": 1, "fats": 1}},
    )
    assert empty.status_code == negative.status_code == 422


def test_custom_food_and_favorite_records_are_not_visible_across_users(authenticated_client, client, database):
    client.app.dependency_overrides[get_current_user] = lambda: AuthenticatedUser(user_id=OTHER_USER_ID)
    foreign_food = _create_custom_food(client)
    foreign_favorite = client.post("/api/favorites", json={
        "food_type": "custom_food",
        "food_id": foreign_food["id"],
    }).json()

    client.app.dependency_overrides[get_current_user] = lambda: AuthenticatedUser(user_id=TEST_USER_ID)
    assert authenticated_client.get(f"/api/custom-foods/{foreign_food['id']}").status_code == 404
    assert authenticated_client.patch(f"/api/custom-foods/{foreign_food['id']}", json={"name": "Steal"}).status_code == 404
    assert authenticated_client.delete(f"/api/custom-foods/{foreign_food['id']}").status_code == 404
    assert authenticated_client.get("/api/favorites").json() == []
    assert authenticated_client.delete(f"/api/favorites/{foreign_favorite['id']}").status_code == 404
    assert database["user_custom_foods"].documents[0]["user_id"] == OTHER_USER_ID


def test_client_cannot_supply_or_override_custom_food_owner(authenticated_client, database):
    response = authenticated_client.post("/api/custom-foods", json={**CUSTOM_FOOD, "user_id": OTHER_USER_ID})
    assert response.status_code == 422
    created = _create_custom_food(authenticated_client)
    assert database["user_custom_foods"].documents[0]["user_id"] == TEST_USER_ID
    assert created["id"] == str(database["user_custom_foods"].documents[0]["_id"])


def test_saved_custom_food_can_be_logged_and_updates_daily_totals(authenticated_client):
    food = _create_custom_food(authenticated_client)
    logged = authenticated_client.post("/api/meals", json={
        "custom_food_id": food["id"],
        "meal_slot": "Breakfast",
        "consumed_at": "2026-11-04T08:00:00Z",
    })

    assert logged.status_code == 201
    assert logged.json()["data_source"] == "custom_food"
    assert logged.json()["custom_food_id"] == food["id"]
    assert logged.json()["custom_serving"] == {"size": 250, "unit": "g"}
    assert logged.json()["micronutrients"]["calcium_mg"] == 180
    daily = authenticated_client.get("/api/nutrition/daily", params={"date": "2026-11-04"}).json()
    assert daily["meal_count"] == 1
    assert daily["totals"]["calories"] == 320


def test_custom_food_meal_creation_rejects_foreign_or_missing_food(authenticated_client, client):
    client.app.dependency_overrides[get_current_user] = lambda: AuthenticatedUser(user_id=OTHER_USER_ID)
    foreign = _create_custom_food(client)
    client.app.dependency_overrides[get_current_user] = lambda: AuthenticatedUser(user_id=TEST_USER_ID)
    response = authenticated_client.post("/api/meals", json={"custom_food_id": foreign["id"]})
    assert response.status_code == 404
    assert response.json()["detail"] == "Custom food not found"


def test_favorites_are_idempotent_user_specific_and_can_log_custom_food(authenticated_client, database):
    food = _create_custom_food(authenticated_client)
    payload = {"food_type": "custom_food", "food_id": food["id"]}
    first = authenticated_client.post("/api/favorites", json=payload)
    duplicate = authenticated_client.post("/api/favorites", json=payload)
    listed = authenticated_client.get("/api/favorites")

    assert first.status_code == duplicate.status_code == 201
    assert duplicate.json()["id"] == first.json()["id"]
    assert len(database["user_favorites"].documents) == 1
    assert listed.json()[0]["food_id"] == food["id"]

    logged = authenticated_client.post(
        f"/api/favorites/{first.json()['id']}/log",
        json={"meal_slot": "Snack", "consumed_at": "2026-11-04T15:30:00Z"},
    )
    assert logged.status_code == 201
    assert logged.json()["name"] == "Overnight oats"
    assert logged.json()["meal_slot"] == "Snack"

    removed = authenticated_client.delete(f"/api/favorites/{first.json()['id']}")
    assert removed.status_code == 204
    assert authenticated_client.get("/api/favorites").json() == []


def test_favorites_support_presets_and_validated_usda_snapshots(authenticated_client):
    preset = authenticated_client.post("/api/favorites", json={
        "food_type": "sample_preset",
        "food_id": "paneer-rice",
    })
    assert preset.status_code == 201
    assert preset.json()["name"] == "Paneer Rice Bowl"
    preset_meal = authenticated_client.post(f"/api/favorites/{preset.json()['id']}/log", json={"meal_slot": "Lunch"})
    assert preset_meal.status_code == 201
    assert preset_meal.json()["preset_id"] == "paneer-rice"

    usda = authenticated_client.post("/api/favorites", json={
        "food_type": "usda_food_data_central",
        "food_id": "12345",
        "name": "Plain yogurt",
        "nutrition": {"calories": 100, "protein": 8, "carbs": 10, "fats": 3, "fiber": 0},
        "serving": {"description": "1 cup", "gram_weight": 245},
    })
    assert usda.status_code == 201
    usda_meal = authenticated_client.post(f"/api/favorites/{usda.json()['id']}/log", json={"meal_slot": "Breakfast"})
    assert usda_meal.status_code == 201
    assert usda_meal.json()["fdc_id"] == 12345
    assert usda_meal.json()["nutrition"]["calories"] == 100


def test_favorite_validation_and_custom_food_deletion_clear_favorites(authenticated_client):
    bad_preset = authenticated_client.post("/api/favorites", json={"food_type": "sample_preset", "food_id": "not-supported"})
    bad_usda = authenticated_client.post("/api/favorites", json={"food_type": "usda_food_data_central", "food_id": "nope"})
    assert bad_preset.status_code == 404
    assert bad_usda.status_code == 422
    food = _create_custom_food(authenticated_client)
    favorite = authenticated_client.post("/api/favorites", json={"food_type": "custom_food", "food_id": food["id"]}).json()
    assert authenticated_client.delete(f"/api/custom-foods/{food['id']}").status_code == 204
    assert authenticated_client.get("/api/favorites").json() == []
    assert authenticated_client.post(f"/api/favorites/{favorite['id']}/log", json={}).status_code == 404


def test_personal_food_endpoints_require_authentication(client):
    assert client.get("/api/custom-foods").status_code == 401
    assert client.get("/api/favorites").status_code == 401
    assert client.post("/api/custom-foods", json=CUSTOM_FOOD).status_code == 401
