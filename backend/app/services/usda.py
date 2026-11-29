import math
import logging
import os
import re
from typing import Any

import httpx
from fastapi import HTTPException

from app.schemas.nutrition import (
    FoodAnalysisResponse,
    FoodMatchOption,
    FoodServing,
    NutritionValues,
)


FDC_API_BASE = "https://api.nal.usda.gov/fdc/v1"
REQUEST_TIMEOUT_SECONDS = 8.0
USDA_DATA_SOURCE = "usda_food_data_central"
USDA_SEARCH_DATA_TYPES = ("Foundation", "SR Legacy", "Survey (FNDDS)")
_LOGGER = logging.getLogger(__name__)

NUTRIENT_IDS = {
    "calories": {1008, 208},
    "protein": {1003, 203},
    "carbs": {1005, 205},
    "fats": {1004, 204},
    "fiber": {1079, 291},
}

NUTRIENT_NAME_PARTS = {
    "calories": ("energy",),
    "protein": ("protein",),
    "carbs": ("carbohydrate",),
    "fats": ("total lipid", "total fat"),
    "fiber": ("fiber, total dietary", "dietary fiber", "fiber"),
}

# These descriptors change the food substantially when the user entered only
# the generic food name. Keep them eligible when the user explicitly asks for
# that preparation (for example, "banana powder").
SPECIALTY_PREPARATIONS = {
    "chip",
    "concentrate",
    "dehydrated",
    "dried",
    "extract",
    "flour",
    "powder",
    "juice",
}


def _normalized_tokens(value: str) -> set[str]:
    tokens = re.findall(r"[a-z0-9]+", value.casefold())
    normalized = set()
    for token in tokens:
        if len(token) > 4 and token.endswith("ies"):
            token = f"{token[:-3]}y"
        elif len(token) > 4 and token.endswith(("sses", "ches", "shes", "xes", "zes", "oes")):
            token = token[:-2]
        elif len(token) > 3 and token.endswith("s") and not token.endswith("ss"):
            token = token[:-1]
        normalized.add(token)
    return normalized


def _candidate_matches_query(query: str, candidate: dict[str, Any]) -> bool:
    description = candidate.get("description")
    if not isinstance(description, str) or not description.strip():
        return False
    query_tokens = _normalized_tokens(query)
    description_tokens = _normalized_tokens(description)
    if not query_tokens or not query_tokens.issubset(description_tokens):
        return False
    unrequested_preparations = (
        SPECIALTY_PREPARATIONS & (description_tokens - query_tokens)
    )
    requested_preparations = SPECIALTY_PREPARATIONS & query_tokens
    return not unrequested_preparations or bool(requested_preparations)


def _candidate_relevance(query: str, candidate: dict[str, Any]) -> tuple[int, int]:
    """Rank matching USDA names by closeness, with exact names first."""
    query_tokens = _normalized_tokens(query)
    description_tokens = _normalized_tokens(str(candidate.get("description") or ""))
    extra_tokens = description_tokens - query_tokens
    return (int(not extra_tokens), -len(extra_tokens))


def _request_exception_category(error: httpx.RequestError) -> str:
    message = str(error).casefold()
    if isinstance(error, httpx.TimeoutException):
        return "timeout"
    if "ssl" in message or "certificate" in message:
        return "ssl"
    if any(marker in message for marker in ("resolve", "name or service", "nodename")):
        return "dns"
    if isinstance(error, httpx.ConnectError):
        return "connection"
    return "network_request"


def _http_error_category(operation: str, response: httpx.Response) -> str:
    status = response.status_code
    body = response.text.casefold()
    if status == 429:
        return "rate_limited"
    if status in {400, 401, 403} and any(
        marker in body for marker in ("api key", "api_key", "apikey", "unauthorized")
    ):
        return "invalid_api_key"
    if status in {401, 403}:
        return "invalid_api_key"
    if status == 400 and operation == "search":
        return "invalid_search_parameters"
    if status >= 500:
        return "upstream_server_error"
    return "upstream_client_error"


def _request_json(
    operation: str,
    url: str,
    params: dict[str, Any] | list[tuple[str, Any]],
    *,
    json_body: dict[str, Any] | None = None,
) -> Any:
    try:
        if json_body is None:
            response = httpx.get(url, params=params, timeout=REQUEST_TIMEOUT_SECONDS)
        else:
            response = httpx.post(
                url,
                params=params,
                json=json_body,
                timeout=REQUEST_TIMEOUT_SECONDS,
            )
        response.raise_for_status()
    except httpx.TimeoutException as error:
        _LOGGER.warning(
            "USDA request failed operation=%s status=none error_category=%s",
            operation,
            _request_exception_category(error),
        )
        raise HTTPException(
            status_code=504,
            detail="USDA FoodData Central took too long to respond. Try again.",
        ) from None
    except httpx.HTTPStatusError as error:
        status = error.response.status_code
        category = _http_error_category(operation, error.response)
        _LOGGER.warning(
            "USDA request failed operation=%s status=%s error_category=%s",
            operation,
            status,
            category,
        )
        status_code = 503 if status == 429 or category == "invalid_api_key" else 502
        raise HTTPException(
            status_code=status_code,
            detail="USDA FoodData Central could not complete the lookup. Try again later.",
        ) from None
    except httpx.RequestError as error:
        _LOGGER.warning(
            "USDA request failed operation=%s status=none error_category=%s",
            operation,
            _request_exception_category(error),
        )
        raise HTTPException(
            status_code=502,
            detail="Could not connect to USDA FoodData Central. Try again later.",
        ) from None

    try:
        return response.json()
    except (ValueError, TypeError):
        _LOGGER.warning(
            "USDA request failed operation=%s status=%s error_category=invalid_json",
            operation,
            response.status_code,
        )
        raise HTTPException(
            status_code=502,
            detail="USDA FoodData Central returned an unreadable response.",
        ) from None


def _read_nutrient(item: dict[str, Any]) -> tuple[int | None, str, str, Any]:
    nutrient = item.get("nutrient")
    nutrient = nutrient if isinstance(nutrient, dict) else {}
    identifier = item.get("nutrientId", nutrient.get("id"))
    try:
        identifier = int(identifier) if identifier is not None else None
    except (TypeError, ValueError):
        identifier = None
    name = str(item.get("nutrientName") or nutrient.get("name") or "").casefold()
    unit = str(item.get("unitName") or nutrient.get("unitName") or "").casefold()
    amount = item.get("amount", item.get("value"))
    return identifier, name, unit, amount


def _nutrient_amounts(food: dict[str, Any]) -> dict[str, float | None]:
    raw_nutrients = food.get("foodNutrients")
    if not isinstance(raw_nutrients, list):
        raw_nutrients = []

    amounts: dict[str, float | None] = {
        "calories": None,
        "protein": None,
        "carbs": None,
        "fats": None,
        "fiber": None,
    }
    units: dict[str, str] = {}

    for item in raw_nutrients:
        if not isinstance(item, dict):
            continue
        identifier, name, unit, raw_amount = _read_nutrient(item)
        try:
            amount = float(raw_amount)
        except (TypeError, ValueError):
            continue
        if not math.isfinite(amount) or amount < 0:
            continue

        for nutrient_name, identifiers in NUTRIENT_IDS.items():
            if amounts[nutrient_name] is not None:
                continue
            name_parts = NUTRIENT_NAME_PARTS[nutrient_name]
            is_match = identifier in identifiers or any(part in name for part in name_parts)
            if is_match:
                amounts[nutrient_name] = amount
                units[nutrient_name] = unit
                break

    if amounts["calories"] is not None and units.get("calories") in {"kj", "kilojoule", "kilojoules"}:
        amounts["calories"] /= 4.184

    for name in ("protein", "carbs", "fats", "fiber"):
        if amounts[name] is not None and units.get(name) in {"mg", "milligram", "milligrams"}:
            amounts[name] /= 1000

    if any(amounts[name] is None for name in ("calories", "protein", "carbs", "fats")):
        _LOGGER.warning(
            "USDA response rejected operation=details status=200 error_category=required_nutrients_missing"
        )
        raise HTTPException(
            status_code=404,
            detail="USDA FoodData Central found this food but does not report complete calories and macronutrients.",
        )
    return amounts


def _default_serving(food: dict[str, Any]) -> FoodServing:
    portions = food.get("foodPortions")
    if isinstance(portions, list):
        valid_portions: list[tuple[tuple[int, int], FoodServing]] = []
        for portion in portions:
            if not isinstance(portion, dict):
                continue
            try:
                gram_weight = float(portion.get("gramWeight"))
            except (TypeError, ValueError):
                continue
            if not math.isfinite(gram_weight) or gram_weight <= 0:
                continue
            description = str(portion.get("portionDescription") or "").strip()
            if not description:
                modifier = str(portion.get("modifier") or "").strip()
                try:
                    amount = float(portion.get("amount"))
                except (TypeError, ValueError):
                    amount = None
                unit = portion.get("measureUnit", {})
                unit_name = unit.get("name", "") if isinstance(unit, dict) else ""
                if modifier:
                    description = modifier
                elif amount and unit_name:
                    description = f"{amount:g} {unit_name}"
                else:
                    description = "1 serving"
            serving = FoodServing(
                description=f"{description[:160]} ({gram_weight:g} g)",
                gram_weight=gram_weight,
            )
            portion_text = " ".join(
                str(value)
                for value in (
                    portion.get("portionDescription"),
                    portion.get("modifier"),
                    portion.get("measureUnit", {}).get("name")
                    if isinstance(portion.get("measureUnit"), dict)
                    else None,
                )
                if value
            ).casefold()
            preference = 0
            if re.search(r"\bmedium\b", portion_text):
                preference += 5
            if re.search(r"\bcup\b", portion_text):
                preference += 4
            if re.search(r"\b(whole|fruit|piece)\b", portion_text):
                preference += 3
            if re.search(r"\b(inch|inches|cm|millimeter|millimeters)\b", portion_text):
                preference -= 2
            if gram_weight < 10:
                preference -= 5
            valid_portions.append(((preference, int(bool(description))), serving))

        if valid_portions:
            return max(valid_portions, key=lambda item: item[0])[1]

    return FoodServing(description="100 g", gram_weight=100)


def _api_key() -> str:
    api_key = os.getenv("USDA_API_KEY", "").strip()
    if not api_key:
        _LOGGER.warning(
            "USDA request failed operation=configuration status=none error_category=missing_api_key"
        )
        raise HTTPException(
            status_code=503,
            detail="USDA food lookup is not configured. Add USDA_API_KEY to backend/.env.",
        )
    return api_key


def _search_food_matches(
    food_name: str,
    api_key: str,
    *,
    result_limit: int,
) -> list[FoodMatchOption]:
    params: list[tuple[str, Any]] = [
        ("api_key", api_key),
    ]
    search_payload = _request_json(
        "search",
        f"{FDC_API_BASE}/foods/search",
        params,
        json_body={
            "query": food_name,
            "pageSize": 25,
            "dataType": list(USDA_SEARCH_DATA_TYPES),
        },
    )
    foods = search_payload.get("foods") if isinstance(search_payload, dict) else None
    if not isinstance(foods, list):
        _LOGGER.warning(
            "USDA response rejected operation=search status=200 error_category=invalid_response_shape"
        )
        raise HTTPException(
            status_code=502,
            detail="USDA FoodData Central returned an invalid search response.",
        )

    matches: list[FoodMatchOption] = []
    seen_ids: set[int] = set()
    for candidate in foods:
        if not isinstance(candidate, dict):
            continue
        description = candidate.get("description")
        if not isinstance(description, str) or not description.strip():
            continue
        try:
            candidate_id = int(candidate.get("fdcId"))
        except (TypeError, ValueError):
            continue
        if candidate_id <= 0 or candidate_id in seen_ids:
            continue
        seen_ids.add(candidate_id)
        matches.append(
            FoodMatchOption(
                fdc_id=candidate_id,
                name=description.strip()[:400],
                category=(
                    str(candidate["dataType"])
                    if candidate.get("dataType")
                    else None
                ),
            )
        )
        if len(matches) >= result_limit:
            break

    return matches


def search_usda_foods(food_name: str, *, result_limit: int = 10) -> list[FoodMatchOption]:
    """Return USDA search suggestions without fetching full nutrient details."""
    return _search_food_matches(
        food_name,
        _api_key(),
        result_limit=max(1, min(result_limit, 25)),
    )


def lookup_usda_food(
    food_name: str, selected_fdc_id: int | None = None
) -> FoodAnalysisResponse:
    api_key = _api_key()
    search_matches = _search_food_matches(food_name, api_key, result_limit=25)

    if selected_fdc_id is None:
        eligible_matches = [
            match for match in search_matches
            if _candidate_matches_query(
                food_name,
                {
                    "description": match.name,
                    "fdcId": match.fdc_id,
                    "dataType": match.category,
                },
            )
        ]
        eligible_matches.sort(
            key=lambda match: _candidate_relevance(
                food_name,
                {"description": match.name},
            ),
            reverse=True,
        )
        selected = eligible_matches[0] if eligible_matches else None
    else:
        selected = next(
            (match for match in search_matches if match.fdc_id == selected_fdc_id),
            None,
        )

    if selected is None:
        if selected_fdc_id is not None:
            raise HTTPException(
                status_code=404,
                detail=f"The selected USDA food is not a match for '{food_name}'. Search again and choose a listed match.",
            )
        raise HTTPException(
            status_code=404,
            detail=f"No USDA FoodData Central match found for '{food_name}'. Try a more specific food name.",
        )

    fdc_id = selected.fdc_id
    response_matches = (eligible_matches if selected_fdc_id is None else search_matches)[:5]

    food = _request_json(
        "details",
        f"{FDC_API_BASE}/food/{fdc_id}",
        {"api_key": api_key},
    )
    if not isinstance(food, dict):
        _LOGGER.warning(
            "USDA response rejected operation=details status=200 error_category=invalid_response_shape"
        )
        raise HTTPException(
            status_code=502,
            detail="USDA FoodData Central returned invalid food details.",
        )

    amounts = _nutrient_amounts(food)
    serving = _default_serving(food)
    scale = serving.gram_weight / 100
    nutrition = NutritionValues(
        calories=round(amounts["calories"] * scale, 4),
        protein=round(amounts["protein"] * scale, 4),
        carbs=round(amounts["carbs"] * scale, 4),
        fats=round(amounts["fats"] * scale, 4),
        fiber=(
            round(amounts["fiber"] * scale, 4)
            if amounts["fiber"] is not None
            else None
        ),
    )
    description = str(food.get("description") or selected.name or food_name).strip()
    data_type = str(food.get("dataType") or selected.category or "USDA FoodData Central")

    return FoodAnalysisResponse(
        fdc_id=fdc_id,
        name=description,
        category=data_type,
        serving=serving,
        nutrition=nutrition,
        data_source=USDA_DATA_SOURCE,
        matches=response_matches,
        notice=(
            f"Nutrition values from USDA FoodData Central for {serving.description}. "
            "Values are scaled from the USDA nutrient amounts per 100 g."
        ),
    )


def lookup_usda_food_by_id(fdc_id: int) -> FoodAnalysisResponse:
    """Load one selected FDC record through the existing trusted USDA client.

    Agentic nutrition uses this adapter after it has offered an FDC ID from
    ``search_usda_foods``. Keeping retrieval here reuses the backend's API key,
    timeout, error handling, nutrient validation, and response contract.
    """
    if isinstance(fdc_id, bool) or not isinstance(fdc_id, int) or fdc_id <= 0:
        raise HTTPException(status_code=422, detail="A positive USDA food ID is required.")

    food = _request_json(
        "details",
        f"{FDC_API_BASE}/food/{fdc_id}",
        {"api_key": _api_key()},
    )
    if not isinstance(food, dict):
        _LOGGER.warning(
            "USDA response rejected operation=details status=200 error_category=invalid_response_shape"
        )
        raise HTTPException(
            status_code=502,
            detail="USDA FoodData Central returned invalid food details.",
        )

    returned_id = food.get("fdcId")
    if returned_id is not None:
        try:
            if int(returned_id) != fdc_id:
                raise ValueError
        except (TypeError, ValueError):
            _LOGGER.warning(
                "USDA response rejected operation=details status=200 error_category=food_id_mismatch"
            )
            raise HTTPException(
                status_code=502,
                detail="USDA FoodData Central returned a different food record.",
            ) from None

    amounts = _nutrient_amounts(food)
    serving = _default_serving(food)
    scale = serving.gram_weight / 100
    description = str(food.get("description") or f"USDA food {fdc_id}").strip()
    data_type = str(food.get("dataType") or "USDA FoodData Central")
    return FoodAnalysisResponse(
        fdc_id=fdc_id,
        name=description,
        category=data_type,
        serving=serving,
        nutrition=NutritionValues(
            calories=round(amounts["calories"] * scale, 4),
            protein=round(amounts["protein"] * scale, 4),
            carbs=round(amounts["carbs"] * scale, 4),
            fats=round(amounts["fats"] * scale, 4),
            fiber=(
                round(amounts["fiber"] * scale, 4)
                if amounts["fiber"] is not None
                else None
            ),
        ),
        data_source=USDA_DATA_SOURCE,
        matches=[],
        notice=(
            f"Nutrition values from USDA FoodData Central for {serving.description}. "
            "Values are scaled from the USDA nutrient amounts per 100 g."
        ),
    )
