from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Response, status
from pymongo.database import Database

from app.auth import AuthenticatedUser, get_current_user
from app.database import get_database
from app.schemas.hydration import (
    HydrationCreateRequest,
    HydrationDayResponse,
    HydrationEntry,
    HydrationUpdateRequest,
)
from app.services.hydration import (
    create_hydration,
    delete_hydration,
    list_hydration_for_day,
    update_hydration,
)


router = APIRouter(prefix="/api/hydration", tags=["hydration"])


@router.post("", response_model=HydrationEntry, status_code=status.HTTP_201_CREATED)
def create(
    request: HydrationCreateRequest,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    database: Database = Depends(get_database),
) -> HydrationEntry:
    return create_hydration(database, request, current_user.user_id)


@router.get("", response_model=HydrationDayResponse)
def list_for_day(
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    hydration_date: date = Query(
        alias="date",
        description="Required UTC day in YYYY-MM-DD format.",
    ),
    database: Database = Depends(get_database),
) -> HydrationDayResponse:
    return list_hydration_for_day(database, current_user.user_id, hydration_date)


@router.patch("/{entry_id}", response_model=HydrationEntry)
def update(
    request: HydrationUpdateRequest,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    entry_id: Annotated[str, Path(pattern=r"^[0-9a-fA-F]{24}$")],
    database: Database = Depends(get_database),
) -> HydrationEntry:
    return update_hydration(database, request, current_user.user_id, entry_id)


@router.delete("/{entry_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove(
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    entry_id: Annotated[str, Path(pattern=r"^[0-9a-fA-F]{24}$")],
    database: Database = Depends(get_database),
) -> Response:
    delete_hydration(database, current_user.user_id, entry_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
