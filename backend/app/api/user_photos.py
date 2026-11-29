from typing import Annotated, Iterator

from fastapi import APIRouter, Depends, File, Path, Request, Response, UploadFile, status
from fastapi.responses import StreamingResponse
from gridfs import GridFSBucket
from pymongo.database import Database

from app.auth import AuthenticatedUser, get_current_user
from app.database import get_database
from app.schemas.photos import FoodImageResponse
from app.services.photos import (
    GRIDFS_BUCKET_NAME,
    PhotoUploadSettings,
    delete_owned_food_image,
    open_owned_food_image,
    upload_food_image,
)


router = APIRouter(prefix="/api/photos", tags=["user food images"])


def get_photo_bucket(request: Request) -> GridFSBucket:
    bucket = getattr(request.app.state, "photo_bucket", None)
    if bucket is None:
        bucket = GridFSBucket(get_database(request), bucket_name=GRIDFS_BUCKET_NAME)
        request.app.state.photo_bucket = bucket
    return bucket


@router.post("", response_model=FoodImageResponse, status_code=status.HTTP_201_CREATED)
def upload(
    request: Request,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    file: Annotated[UploadFile, File(description="JPEG, PNG, or WEBP food image")],
    database: Database = Depends(get_database),
    bucket: GridFSBucket = Depends(get_photo_bucket),
) -> FoodImageResponse:
    settings = getattr(request.app.state, "photo_upload_settings", None)
    if settings is None:
        settings = PhotoUploadSettings.from_environment()
    return upload_food_image(
        database,
        bucket,
        file,
        current_user.user_id,
        settings.max_upload_bytes,
    )


@router.get("/{photo_id}")
def retrieve(
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    photo_id: Annotated[
        str,
        Path(pattern=r"^[0-9a-fA-F]{24}$", description="Food image ID returned by POST /api/photos."),
    ],
    database: Database = Depends(get_database),
    bucket: GridFSBucket = Depends(get_photo_bucket),
) -> Response:
    document, grid_out = open_owned_food_image(
        database,
        bucket,
        current_user.user_id,
        photo_id,
    )

    def stream_image() -> Iterator[bytes]:
        try:
            while True:
                chunk = grid_out.read(64 * 1024)
                if not chunk:
                    break
                yield chunk
        finally:
            grid_out.close()

    return StreamingResponse(
        stream_image(),
        media_type=document["content_type"],
        headers={
            "Content-Length": str(document["size_bytes"]),
            "Content-Disposition": f'inline; filename="{document["filename"]}"',
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.delete("/{photo_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove(
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    photo_id: Annotated[
        str,
        Path(pattern=r"^[0-9a-fA-F]{24}$", description="Food image ID returned by POST /api/photos."),
    ],
    database: Database = Depends(get_database),
    bucket: GridFSBucket = Depends(get_photo_bucket),
) -> Response:
    delete_owned_food_image(database, bucket, current_user.user_id, photo_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
