"""Private, owner-scoped food photo storage backed by MongoDB GridFS."""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from io import BytesIO
import logging
import os
import uuid

from bson import ObjectId
from fastapi import HTTPException, UploadFile
from gridfs import GridFSBucket
from gridfs.errors import NoFile
from PIL import Image, ImageOps, UnidentifiedImageError
from pymongo.database import Database

from app.schemas.photos import FoodImageResponse


_LOGGER = logging.getLogger(__name__)
GRIDFS_BUCKET_NAME = "food_images"
DEFAULT_MAX_IMAGE_UPLOAD_BYTES = 10 * 1024 * 1024
MAX_CONFIGURABLE_IMAGE_UPLOAD_BYTES = 50 * 1024 * 1024
MAX_IMAGE_PIXELS = 40_000_000
ORPHANED_UPLOAD_RETENTION = timedelta(days=7)
_IMAGE_FORMATS = {
    "JPEG": ("image/jpeg", ".jpg"),
    "PNG": ("image/png", ".png"),
    "WEBP": ("image/webp", ".webp"),
}


@dataclass(frozen=True)
class PhotoUploadSettings:
    max_upload_bytes: int = DEFAULT_MAX_IMAGE_UPLOAD_BYTES

    @classmethod
    def from_environment(cls) -> "PhotoUploadSettings":
        raw_value = os.getenv("MAX_IMAGE_UPLOAD_BYTES", "").strip()
        if not raw_value:
            return cls()
        try:
            size = int(raw_value)
        except ValueError:
            raise RuntimeError("MAX_IMAGE_UPLOAD_BYTES must be a positive integer") from None
        if size <= 0 or size > MAX_CONFIGURABLE_IMAGE_UPLOAD_BYTES:
            raise RuntimeError(
                "MAX_IMAGE_UPLOAD_BYTES must be between 1 and 52428800"
            )
        return cls(max_upload_bytes=size)


def parse_photo_id(photo_id: str) -> ObjectId:
    if not ObjectId.is_valid(photo_id):
        raise HTTPException(status_code=422, detail="photo_id must be a valid id")
    return ObjectId(photo_id)


def _read_upload(upload: UploadFile, max_bytes: int) -> bytes:
    chunks: list[bytes] = []
    size = 0
    while True:
        chunk = upload.file.read(min(64 * 1024, max_bytes + 1 - size))
        if not chunk:
            break
        size += len(chunk)
        if size > max_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"Image exceeds the {max_bytes}-byte upload limit",
            )
        chunks.append(chunk)
    if size == 0:
        raise HTTPException(status_code=422, detail="The uploaded image is empty")
    return b"".join(chunks)


def _validate_image_content(content: bytes, max_bytes: int) -> tuple[str, str, bytes]:
    try:
        with Image.open(BytesIO(content)) as image:
            image_format = image.format
            if image_format not in _IMAGE_FORMATS:
                raise HTTPException(
                    status_code=415,
                    detail="Upload a valid JPEG, PNG, or WEBP image",
                )
            width, height = image.size
            if getattr(image, "n_frames", 1) != 1:
                raise HTTPException(
                    status_code=415,
                    detail="Animated images are not supported; upload a still image",
                )
            if width <= 0 or height <= 0 or width * height > MAX_IMAGE_PIXELS:
                raise HTTPException(
                    status_code=422,
                    detail="Image dimensions exceed the supported limit",
                )
            image.verify()
        with Image.open(BytesIO(content)) as decoded_image:
            decoded_image.load()
            normalized = ImageOps.exif_transpose(decoded_image)
            has_alpha = "A" in normalized.getbands() or "transparency" in normalized.info
            if image_format == "JPEG":
                normalized = normalized.convert("RGB")
            elif has_alpha:
                normalized = normalized.convert("RGBA")
            else:
                normalized = normalized.convert("RGB")
            normalized.info.clear()
            output = BytesIO()
            if image_format == "JPEG":
                save_options = {"quality": 90, "optimize": True}
            elif image_format == "PNG":
                save_options = {"optimize": True}
            elif image_format == "WEBP":
                save_options = {"quality": 90, "method": 4}
            normalized.save(output, format=image_format, **save_options)
            safe_content = output.getvalue()
    except HTTPException:
        raise
    except (
        UnidentifiedImageError,
        OSError,
        ValueError,
        Image.DecompressionBombError,
        Image.DecompressionBombWarning,
    ):
        raise HTTPException(
            status_code=415,
            detail="Upload a valid JPEG, PNG, or WEBP image",
        ) from None

    format_details = _IMAGE_FORMATS.get(image_format or "")
    if format_details is None:
        raise HTTPException(
            status_code=415,
            detail="Upload a valid JPEG, PNG, or WEBP image",
        )
    if len(safe_content) > max_bytes:
        raise HTTPException(
            status_code=413,
            detail=f"Processed image exceeds the {max_bytes}-byte upload limit",
        )
    return (*format_details, safe_content)


def _response_for(document: dict) -> FoodImageResponse:
    return FoodImageResponse(
        id=str(document["_id"]),
        filename=document["filename"],
        content_type=document["content_type"],
        size_bytes=document["size_bytes"],
        created_at=document["created_at"],
        url=f"/api/photos/{document['_id']}",
    )


def upload_food_image(
    database: Database,
    bucket: GridFSBucket,
    upload: UploadFile,
    user_id: str,
    max_upload_bytes: int,
) -> FoodImageResponse:
    source_content = _read_upload(upload, max_upload_bytes)
    content_type, extension, content = _validate_image_content(
        source_content,
        max_upload_bytes,
    )
    photo_id = ObjectId()
    filename = f"{uuid.uuid4().hex}{extension}"
    created_at = datetime.now(UTC)

    gridfs_id = bucket.upload_from_stream(
        filename,
        content,
        metadata={
            "photo_id": str(photo_id),
            "user_id": user_id,
            "content_type": content_type,
        },
    )
    document = {
        "_id": photo_id,
        "gridfs_id": gridfs_id,
        "user_id": user_id,
        "filename": filename,
        "content_type": content_type,
        "size_bytes": len(content),
        "created_at": created_at,
    }
    try:
        database["user_photos"].insert_one(document)
    except Exception:
        # A failed metadata write must not leave an unowned GridFS object behind.
        try:
            bucket.delete(gridfs_id)
        except Exception:
            _LOGGER.error("GridFS upload rollback failed for a food image")
        raise
    return _response_for(document)


def open_owned_food_image(
    database: Database,
    bucket: GridFSBucket,
    user_id: str,
    photo_id: str,
):
    object_id = parse_photo_id(photo_id)
    document = database["user_photos"].find_one({"_id": object_id, "user_id": user_id})
    if document is None:
        raise HTTPException(status_code=404, detail="Food image not found")
    try:
        grid_out = bucket.open_download_stream(document["gridfs_id"])
    except NoFile:
        _remove_stale_photo_metadata(database, document)
        raise HTTPException(status_code=404, detail="Food image not found") from None

    file_metadata = grid_out.metadata or {}
    if (
        file_metadata.get("user_id") != user_id
        or file_metadata.get("photo_id") != str(object_id)
    ):
        grid_out.close()
        raise HTTPException(status_code=404, detail="Food image not found")
    return document, grid_out


def _remove_stale_photo_metadata(database: Database, document: dict) -> None:
    photo_id = str(document["_id"])
    database["user_photos"].delete_one({"_id": document["_id"]})
    database["user_meals"].update_many(
        {"user_id": document["user_id"], "photo_id": photo_id},
        {"$unset": {"photo_id": ""}},
    )


def delete_owned_food_image(
    database: Database,
    bucket: GridFSBucket,
    user_id: str,
    photo_id: str,
) -> None:
    object_id = parse_photo_id(photo_id)
    document = database["user_photos"].find_one({"_id": object_id, "user_id": user_id})
    if document is None:
        raise HTTPException(status_code=404, detail="Food image not found")

    # Delete the bytes first. If GridFS is unavailable, existing meal and
    # metadata records remain intact so the caller can safely retry.
    try:
        bucket.delete(document["gridfs_id"])
    except NoFile:
        pass
    photo_reference = str(object_id)
    database["user_meals"].update_many(
        {"user_id": user_id, "photo_id": photo_reference},
        {"$unset": {"photo_id": ""}},
    )
    database["user_photos"].delete_one({"_id": object_id, "user_id": user_id})


def reconcile_food_images(database: Database, bucket: GridFSBucket) -> None:
    """Remove incomplete GridFS writes and expired uploads with no meal link."""

    photo_collection = database["user_photos"]
    meal_collection = database["user_meals"]
    now = datetime.now(UTC)
    metadata_by_gridfs_id = {
        document["gridfs_id"]: document
        for document in photo_collection.find({})
    }

    for grid_file in bucket.find():
        gridfs_id = grid_file._id
        document = metadata_by_gridfs_id.pop(gridfs_id, None)
        if document is None:
            try:
                bucket.delete(gridfs_id)
            except NoFile:
                pass
            continue
        created_at = document.get("created_at")
        if created_at is None:
            continue
        if created_at.tzinfo is None:
            created_at = created_at.replace(tzinfo=UTC)
        if now - created_at.astimezone(UTC) < ORPHANED_UPLOAD_RETENTION:
            continue
        meal_exists = meal_collection.find_one({
            "user_id": document["user_id"],
            "photo_id": str(document["_id"]),
        })
        if meal_exists is None:
            try:
                bucket.delete(gridfs_id)
            except NoFile:
                pass
            photo_collection.delete_one({"_id": document["_id"]})

    # A metadata record whose GridFS chunks/file were removed out of band is
    # stale; remove its meal references as part of reconciliation.
    for document in metadata_by_gridfs_id.values():
        _remove_stale_photo_metadata(database, document)
