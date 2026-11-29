from datetime import UTC, datetime

from bson import ObjectId

from tests.conftest import TEST_USER_ID


OTHER_USER_ID = "22222222-2222-4222-8222-222222222222"


def _seed_meal(
    database,
    user_id,
    *,
    day="2026-11-03",
    calories=500.0,
    protein=30.0,
    carbs=50.0,
    fats=20.0,
    fiber=5.0,
):
    consumed_at = datetime.fromisoformat(f"{day}T12:30:00+00:00")
    database["user_meals"].insert_one({
        "_id": ObjectId(),
        "user_id": user_id,
        "preset_id": None,
        "name": "Test meal",
        "meal_slot": "Lunch",
        "consumed_at": consumed_at,
        "meal_day": day,
        "nutrition": {
            "calories": calories,
            "protein": protein,
            "carbs": carbs,
            "fats": fats,
            "fiber": fiber,
        },
        "data_source": "user_provided",
        "fdc_id": None,
        "serving": None,
    })


def test_trends_endpoint_requires_authentication(client):
    response = client.get("/api/nutrition/trends")
    assert response.status_code == 401


def test_trends_defaults_to_7_days_with_empty_account(authenticated_client):
    response = authenticated_client.get("/api/nutrition/trends")
    assert response.status_code == 200
    data = response.json()
    assert data["days_count"] == 7
    assert data["logged_days_count"] == 0
    assert len(data["daily_trends"]) == 7
    for day in data["daily_trends"]:
        assert day["has_data"] is False
        assert day["meal_count"] == 0
        assert day["totals"]["calories"] == 0.0
    assert data["averages"]["calories"] == 0.0
    assert data["averages"]["protein"] == 0.0
    assert data["averages"]["fiber"] == 0.0


def test_trends_aggregates_multiple_days_and_calculates_averages(authenticated_client, database):
    # Day 1: 2 meals (total 1000 kcal, 60g protein, 80g carbs, 30g fats, 10g fiber)
    _seed_meal(database, TEST_USER_ID, day="2026-11-01", calories=600.0, protein=35.0, carbs=50.0, fats=15.0, fiber=6.0)
    _seed_meal(database, TEST_USER_ID, day="2026-11-01", calories=400.0, protein=25.0, carbs=30.0, fats=15.0, fiber=4.0)

    # Day 2: 1 meal (500 kcal, 30g protein, 50g carbs, 20g fats, 5g fiber)
    _seed_meal(database, TEST_USER_ID, day="2026-11-02", calories=500.0, protein=30.0, carbs=50.0, fats=20.0, fiber=5.0)

    # Day 3: No meals

    # Day 4: 1 meal (700 kcal, 40g protein, 70g carbs, 25g fats, 7g fiber)
    _seed_meal(database, TEST_USER_ID, day="2026-11-04", calories=700.0, protein=40.0, carbs=70.0, fats=25.0, fiber=7.0)

    response = authenticated_client.get(
        "/api/nutrition/trends",
        params={"start_date": "2026-11-01", "end_date": "2026-11-04"},
    )
    assert response.status_code == 200
    data = response.json()

    assert data["start_date"] == "2026-11-01"
    assert data["end_date"] == "2026-11-04"
    assert data["days_count"] == 4
    assert data["logged_days_count"] == 3

    trends = data["daily_trends"]
    assert len(trends) == 4

    # Day 1
    assert trends[0]["date"] == "2026-11-01"
    assert trends[0]["has_data"] is True
    assert trends[0]["meal_count"] == 2
    assert trends[0]["totals"]["calories"] == 1000.0
    assert trends[0]["totals"]["protein"] == 60.0
    assert trends[0]["totals"]["carbs"] == 80.0
    assert trends[0]["totals"]["fats"] == 30.0
    assert trends[0]["totals"]["fiber"] == 10.0

    # Day 2
    assert trends[1]["date"] == "2026-11-02"
    assert trends[1]["has_data"] is True
    assert trends[1]["meal_count"] == 1
    assert trends[1]["totals"]["calories"] == 500.0

    # Day 3 (empty)
    assert trends[2]["date"] == "2026-11-03"
    assert trends[2]["has_data"] is False
    assert trends[2]["meal_count"] == 0
    assert trends[2]["totals"]["calories"] == 0.0

    # Day 4
    assert trends[3]["date"] == "2026-11-04"
    assert trends[3]["has_data"] is True
    assert trends[3]["meal_count"] == 1
    assert trends[3]["totals"]["calories"] == 700.0

    # Averages over 4 days:
    # Calories: (1000 + 500 + 0 + 700) / 4 = 2200 / 4 = 550.0
    # Protein: (60 + 30 + 0 + 40) / 4 = 130 / 4 = 32.5
    # Carbs: (80 + 50 + 0 + 70) / 4 = 200 / 4 = 50.0
    # Fats: (30 + 20 + 0 + 25) / 4 = 75 / 4 = 18.8
    # Fiber: (10 + 5 + 0 + 7) / 4 = 22 / 4 = 5.5
    averages = data["averages"]
    assert averages["calories"] == 550.0
    assert averages["protein"] == 32.5
    assert averages["carbs"] == 50.0
    assert averages["fats"] == 18.8
    assert averages["fiber"] == 5.5


def test_trends_isolates_user_data(authenticated_client, database):
    # Seed meals for another user
    _seed_meal(database, OTHER_USER_ID, day="2026-11-02", calories=900.0)

    # Seed meals for authenticated user
    _seed_meal(database, TEST_USER_ID, day="2026-11-02", calories=300.0)

    response = authenticated_client.get(
        "/api/nutrition/trends",
        params={"start_date": "2026-11-02", "end_date": "2026-11-02"},
    )
    assert response.status_code == 200
    data = response.json()
    assert data["logged_days_count"] == 1
    assert data["daily_trends"][0]["totals"]["calories"] == 300.0
    assert data["averages"]["calories"] == 300.0


def test_trends_handles_unreported_fiber(authenticated_client, database):
    _seed_meal(database, TEST_USER_ID, day="2026-11-01", fiber=None)

    response = authenticated_client.get(
        "/api/nutrition/trends",
        params={"start_date": "2026-11-01", "end_date": "2026-11-01"},
    )
    assert response.status_code == 200
    data = response.json()
    assert data["daily_trends"][0]["totals"]["fiber"] is None
    assert data["averages"]["fiber"] is None


def test_daily_totals_treat_missing_fiber_as_unreported(authenticated_client, database):
    _seed_meal(database, TEST_USER_ID, day="2026-11-01")
    del database["user_meals"].documents[0]["nutrition"]["fiber"]

    response = authenticated_client.get(
        "/api/nutrition/daily",
        params={"date": "2026-11-01"},
    )

    assert response.status_code == 200
    assert response.json()["totals"]["calories"] == 500
    assert response.json()["totals"]["fiber"] is None


def test_trends_validates_dates_and_windows(authenticated_client):
    # start_date > end_date
    invalid_range = authenticated_client.get(
        "/api/nutrition/trends",
        params={"start_date": "2026-11-05", "end_date": "2026-11-01"},
    )
    assert invalid_range.status_code == 422
    assert "must be on or before" in invalid_range.json()["detail"]

    # range > 90 days
    wide_range = authenticated_client.get(
        "/api/nutrition/trends",
        params={"start_date": "2026-01-01", "end_date": "2026-05-01"},
    )
    assert wide_range.status_code == 422
    assert "cannot exceed 90 days" in wide_range.json()["detail"]

    # days < 1
    too_few_days = authenticated_client.get(
        "/api/nutrition/trends",
        params={"days": 0},
    )
    assert too_few_days.status_code == 422

    # days > 90
    too_many_days = authenticated_client.get(
        "/api/nutrition/trends",
        params={"days": 91},
    )
    assert too_many_days.status_code == 422
