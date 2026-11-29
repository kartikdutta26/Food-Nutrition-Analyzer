"""Small process-local rate limiter for public provider-backed food APIs."""

from __future__ import annotations

import math
import os
import time
from dataclasses import dataclass
from threading import Lock
from typing import Callable, Mapping


ANALYZE_ENDPOINT = "analyze"
SEARCH_ENDPOINT = "search"
PHOTO_ENDPOINT = "photo"
AGENTIC_ENDPOINT = "agentic"


def _positive_int_setting(
    environment: Mapping[str, str],
    name: str,
    default: int,
) -> int:
    raw_value = environment.get(name)
    if raw_value is None or not raw_value.strip():
        return default
    try:
        value = int(raw_value)
    except ValueError:
        raise ValueError(f"{name} must be a positive integer") from None
    if value <= 0:
        raise ValueError(f"{name} must be a positive integer")
    return value


@dataclass(frozen=True)
class FoodRateLimitSettings:
    analyze_requests: int = 30
    photo_requests: int = 60
    window_seconds: int = 60
    search_requests: int = 60
    agentic_requests: int = 10

    def __post_init__(self) -> None:
        for name, value in (
            ("FOOD_ANALYZE_RATE_LIMIT", self.analyze_requests),
            ("FOOD_PHOTO_RATE_LIMIT", self.photo_requests),
            ("FOOD_SEARCH_RATE_LIMIT", self.search_requests),
            ("NUTRIAI_AGENTIC_RATE_LIMIT", self.agentic_requests),
            ("FOOD_RATE_LIMIT_WINDOW_SECONDS", self.window_seconds),
        ):
            if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
                raise ValueError(f"{name} must be a positive integer")

    @classmethod
    def from_environment(
        cls,
        environment: Mapping[str, str] | None = None,
    ) -> FoodRateLimitSettings:
        values = os.environ if environment is None else environment
        return cls(
            analyze_requests=_positive_int_setting(
                values,
                "FOOD_ANALYZE_RATE_LIMIT",
                30,
            ),
            photo_requests=_positive_int_setting(
                values,
                "FOOD_PHOTO_RATE_LIMIT",
                60,
            ),
            search_requests=_positive_int_setting(
                values,
                "FOOD_SEARCH_RATE_LIMIT",
                60,
            ),
            agentic_requests=_positive_int_setting(
                values,
                "NUTRIAI_AGENTIC_RATE_LIMIT",
                10,
            ),
            window_seconds=_positive_int_setting(
                values,
                "FOOD_RATE_LIMIT_WINDOW_SECONDS",
                60,
            ),
        )


class InMemoryFoodRateLimiter:
    """Thread-safe per-client fixed-window counters, isolated by endpoint."""

    def __init__(
        self,
        settings: FoodRateLimitSettings,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._settings = settings
        self._clock = clock
        self._lock = Lock()
        self._windows: dict[tuple[str, str], tuple[int, int]] = {}
        self._last_cleanup_window: int | None = None

    @staticmethod
    def endpoint_for_request(method: str, path: str) -> str | None:
        if method == "POST" and path == "/api/food/analyze":
            return ANALYZE_ENDPOINT
        if method == "GET" and path == "/api/food/search":
            return SEARCH_ENDPOINT
        if method == "GET" and path == "/api/food/photo":
            return PHOTO_ENDPOINT
        if method in {"GET", "POST"} and path.startswith("/api/agentic/"):
            return AGENTIC_ENDPOINT
        return None

    def check(self, endpoint: str, client_address: str) -> int | None:
        if endpoint == ANALYZE_ENDPOINT:
            request_limit = self._settings.analyze_requests
        elif endpoint == PHOTO_ENDPOINT:
            request_limit = self._settings.photo_requests
        elif endpoint == SEARCH_ENDPOINT:
            request_limit = self._settings.search_requests
        elif endpoint == AGENTIC_ENDPOINT:
            request_limit = self._settings.agentic_requests
        else:
            return None

        now = self._clock()
        window_number = math.floor(now / self._settings.window_seconds)
        key = (endpoint, client_address)

        with self._lock:
            if self._last_cleanup_window != window_number:
                expired_keys = [
                    stored_key
                    for stored_key, (stored_window, _) in self._windows.items()
                    if stored_window < window_number
                ]
                for expired_key in expired_keys:
                    del self._windows[expired_key]
                self._last_cleanup_window = window_number

            previous = self._windows.get(key)
            if previous is None or previous[0] != window_number:
                self._windows[key] = (window_number, 1)
                return None

            if previous[1] >= request_limit:
                window_end = (window_number + 1) * self._settings.window_seconds
                return max(1, math.ceil(window_end - now))

            self._windows[key] = (window_number, previous[1] + 1)
            return None
