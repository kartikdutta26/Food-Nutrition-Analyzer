from app.rate_limit import FoodRateLimitSettings, InMemoryFoodRateLimiter
from app.schemas.photos import FoodPhotoResponse


def _limiter(client, *, analyze=30, photo=60, search=60, window=60):
    client.app.state.food_rate_limiter = InMemoryFoodRateLimiter(
        FoodRateLimitSettings(
            analyze_requests=analyze,
            photo_requests=photo,
            window_seconds=window,
            search_requests=search,
        )
    )


def test_rate_limit_settings_use_defaults_and_environment_names():
    defaults = FoodRateLimitSettings.from_environment({})
    configured = FoodRateLimitSettings.from_environment(
        {
            "FOOD_ANALYZE_RATE_LIMIT": "7",
            "FOOD_PHOTO_RATE_LIMIT": "11",
            "FOOD_SEARCH_RATE_LIMIT": "13",
            "FOOD_RATE_LIMIT_WINDOW_SECONDS": "45",
        }
    )

    assert defaults == FoodRateLimitSettings(30, 60, 60, 60)
    assert configured == FoodRateLimitSettings(7, 11, 45, 13)


def test_rate_limit_settings_reject_invalid_values_without_echoing_them():
    try:
        FoodRateLimitSettings.from_environment(
            {"FOOD_ANALYZE_RATE_LIMIT": "not-a-number-sensitive-value"}
        )
    except ValueError as error:
        assert str(error) == "FOOD_ANALYZE_RATE_LIMIT must be a positive integer"
        assert "not-a-number-sensitive-value" not in str(error)
    else:
        raise AssertionError("Invalid rate-limit configuration should fail fast")


def test_fixed_window_limiter_resets_after_expiry():
    now = [100.0]
    limiter = InMemoryFoodRateLimiter(
        FoodRateLimitSettings(analyze_requests=1, photo_requests=1, window_seconds=10),
        clock=lambda: now[0],
    )

    assert limiter.check("analyze", "198.51.100.4") is None
    assert limiter.check("analyze", "198.51.100.4") == 10
    now[0] = 110.0
    assert limiter.check("analyze", "198.51.100.4") is None


def test_food_analysis_is_allowed_within_limit_then_returns_429(client):
    _limiter(client, analyze=2, photo=3)
    payload = {"preset_id": "paneer-rice"}

    first = client.post("/api/food/analyze", json=payload)
    second = client.post("/api/food/analyze", json=payload)
    blocked = client.post("/api/food/analyze", json=payload)

    assert first.status_code == 200
    assert second.status_code == 200
    assert blocked.status_code == 429
    assert blocked.json() == {"detail": "Rate limit exceeded. Try again shortly."}
    assert 1 <= int(blocked.headers["Retry-After"]) <= 60
    assert "testclient" not in blocked.text


def test_food_autocomplete_search_is_rate_limited_independently(client, monkeypatch):
    _limiter(client, analyze=2, search=1, photo=3)
    monkeypatch.setattr("app.api.food.search_usda_foods", lambda _query: [])

    first = client.get("/api/food/search", params={"query": "apple"})
    blocked = client.get("/api/food/search", params={"query": "banana"})
    analysis = client.post("/api/food/analyze", json={"preset_id": "paneer-rice"})

    assert first.status_code == 200
    assert first.json() == {"items": []}
    assert blocked.status_code == 429
    assert "Retry-After" in blocked.headers
    assert analysis.status_code == 200


def test_photo_and_analysis_limits_are_independent(client, monkeypatch):
    _limiter(client, analyze=1, photo=2)
    photo = FoodPhotoResponse(
        image_url="https://images.example.test/food.jpg",
        photographer_name="Test Photographer",
        photographer_profile_url="https://images.example.test/photographer",
        attribution_url="https://images.example.test/attribution",
    )
    monkeypatch.setattr("app.api.photos.search_food_photo", lambda _name: photo)

    analysis_allowed = client.post(
        "/api/food/analyze",
        json={"preset_id": "paneer-rice"},
    )
    analysis_limited = client.post(
        "/api/food/analyze",
        json={"preset_id": "paneer-rice"},
    )
    photo_first = client.get("/api/food/photo", params={"food_name": "apple"})
    photo_second = client.get("/api/food/photo", params={"food_name": "apple"})
    photo_limited = client.get("/api/food/photo", params={"food_name": "apple"})

    assert analysis_allowed.status_code == 200
    assert analysis_limited.status_code == 429
    assert photo_first.status_code == 200
    assert photo_second.status_code == 200
    assert photo_limited.status_code == 429
    assert "Retry-After" in photo_limited.headers


def test_arbitrary_forwarded_for_values_do_not_change_the_client_bucket(client):
    _limiter(client, analyze=1)
    payload = {"preset_id": "paneer-rice"}

    first = client.post(
        "/api/food/analyze",
        json=payload,
        headers={"X-Forwarded-For": "198.51.100.20"},
    )
    second = client.post(
        "/api/food/analyze",
        json=payload,
        headers={"X-Forwarded-For": "203.0.113.99"},
    )

    assert first.status_code == 200
    assert second.status_code == 429


def test_provider_rate_limit_does_not_throttle_authenticated_endpoints(authenticated_client):
    _limiter(authenticated_client, analyze=1)

    first = authenticated_client.post(
        "/api/food/analyze",
        json={"preset_id": "paneer-rice"},
    )
    limited = authenticated_client.post(
        "/api/food/analyze",
        json={"preset_id": "paneer-rice"},
    )
    profile = authenticated_client.get("/api/profile")

    assert first.status_code == 200
    assert limited.status_code == 429
    assert profile.status_code == 200
