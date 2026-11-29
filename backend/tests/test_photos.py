from datetime import UTC, datetime, timedelta
from io import BytesIO

from PIL import Image
from bson import ObjectId
from pymongo.errors import PyMongoError

from app.services.photos import PhotoUploadSettings, reconcile_food_images
from tests.conftest import TEST_USER_ID


OTHER_USER_ID = "22222222-2222-4222-8222-222222222222"


def _png_bytes(*, noisy=False):
    image = Image.new("RGB", (12, 12))
    if noisy:
        image.putdata([
            (index % 256, (index * 3) % 256, (index * 7) % 256)
            for index in range(12 * 12)
        ])
    else:
        image.putpixel((0, 0), (20, 140, 130))
    output = BytesIO()
    image.save(output, format="PNG")
    return output.getvalue()


def _upload(client, payload=None, filename="meal.png", content_type="image/png"):
    return client.post(
        "/api/photos",
        data=payload or {},
        files={"file": (filename, _png_bytes(), content_type)},
    )


def test_photo_upload_requires_authentication(client):
    photo_id = str(ObjectId())

    upload = _upload(client)
    retrieve = client.get(f"/api/photos/{photo_id}")
    delete = client.delete(f"/api/photos/{photo_id}")

    assert upload.status_code == retrieve.status_code == delete.status_code == 401


def test_upload_uses_decoded_file_type_owner_and_generated_filename(
    authenticated_client,
    database,
):
    response = _upload(
        authenticated_client,
        payload={"user_id": OTHER_USER_ID},
        filename="../../unsafe meal.png",
        content_type="text/plain",
    )

    assert response.status_code == 201
    uploaded = response.json()
    assert uploaded["content_type"] == "image/png"
    assert 0 < uploaded["size_bytes"] <= len(_png_bytes()) + 100
    assert uploaded["url"] == f"/api/photos/{uploaded['id']}"
    assert ".." not in uploaded["filename"]
    assert "/" not in uploaded["filename"]
    assert database["user_photos"].documents[0]["user_id"] == TEST_USER_ID
    assert database["user_photos"].documents[0]["filename"] == uploaded["filename"]


def test_upload_rejects_invalid_image_bytes_even_with_image_extension(authenticated_client):
    response = authenticated_client.post(
        "/api/photos",
        files={"file": ("fake.png", b"this is not an image", "image/png")},
    )

    assert response.status_code == 415
    assert response.json()["detail"] == "Upload a valid JPEG, PNG, or WEBP image"


def test_upload_enforces_configured_maximum_size(authenticated_client):
    authenticated_client.app.state.photo_upload_settings = PhotoUploadSettings(
        max_upload_bytes=100,
    )
    response = authenticated_client.post(
        "/api/photos",
        files={"file": ("large.png", _png_bytes(noisy=True), "image/png")},
    )

    assert response.status_code == 413
    assert "100-byte upload limit" in response.json()["detail"]


def test_retrieve_streams_private_image_with_security_headers(authenticated_client):
    created = _upload(authenticated_client).json()

    response = authenticated_client.get(created["url"])

    assert response.status_code == 200
    with Image.open(BytesIO(response.content)) as saved_image:
        assert saved_image.format == "PNG"
        assert saved_image.getpixel((0, 0)) == (20, 140, 130)
    assert response.headers["content-type"] == "image/png"
    assert response.headers["cache-control"] == "private, no-store"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert "inline; filename=\"" in response.headers["content-disposition"]


def test_retrieve_and_delete_hide_another_users_image(authenticated_client, client):
    created = _upload(authenticated_client).json()
    authenticated_client.app.dependency_overrides.clear()
    from app.auth import AuthenticatedUser, get_current_user

    client.app.dependency_overrides[get_current_user] = lambda: AuthenticatedUser(
        user_id=OTHER_USER_ID
    )

    retrieve = client.get(created["url"])
    delete = client.delete(created["url"])

    assert retrieve.status_code == delete.status_code == 404
    assert retrieve.json() == delete.json() == {"detail": "Food image not found"}


def test_meal_creation_checks_image_ownership_and_prevents_reuse(
    authenticated_client,
    client,
    database,
):
    created = _upload(authenticated_client).json()
    meal_request = {"preset_id": "paneer-rice", "photo_id": created["id"]}
    linked_meal = authenticated_client.post("/api/meals", json=meal_request)

    assert linked_meal.status_code == 201
    assert linked_meal.json()["photo_id"] == created["id"]
    assert database["user_meals"].documents[0]["user_id"] == TEST_USER_ID

    duplicate = authenticated_client.post("/api/meals", json=meal_request)
    assert duplicate.status_code == 409

    from app.auth import AuthenticatedUser, get_current_user

    client.app.dependency_overrides[get_current_user] = lambda: AuthenticatedUser(
        user_id=OTHER_USER_ID
    )
    foreign = client.post("/api/meals", json=meal_request)
    assert foreign.status_code == 404
    assert foreign.json() == {"detail": "Food image not found"}


def test_delete_removes_gridfs_metadata_and_meal_reference(authenticated_client, database):
    created = _upload(authenticated_client).json()
    meal = authenticated_client.post(
        "/api/meals",
        json={"preset_id": "paneer-rice", "photo_id": created["id"]},
    ).json()

    response = authenticated_client.delete(created["url"])

    assert response.status_code == 204
    assert database["user_photos"].documents == []
    assert database["user_meals"].documents[0]["_id"] == ObjectId(meal["id"])
    assert "photo_id" not in database["user_meals"].documents[0]
    assert authenticated_client.get(created["url"]).status_code == 404
    assert authenticated_client.app.state.photo_bucket.files == {}


def test_gridfs_delete_failure_keeps_photo_metadata_and_meal_reference(
    authenticated_client,
    database,
):
    created = _upload(authenticated_client).json()
    authenticated_client.post(
        "/api/meals",
        json={"preset_id": "paneer-rice", "photo_id": created["id"]},
    )
    authenticated_client.app.state.photo_bucket.fail_delete = True

    response = authenticated_client.delete(created["url"])

    assert response.status_code == 503
    assert len(database["user_photos"].documents) == 1
    assert database["user_meals"].documents[0]["photo_id"] == created["id"]
    assert len(authenticated_client.app.state.photo_bucket.files) == 1


def test_failed_metadata_insert_rolls_back_gridfs_file(authenticated_client, database):
    database["user_photos"].failure = PyMongoError("simulated metadata failure")

    response = _upload(authenticated_client)

    assert response.status_code == 503
    assert response.json() == {"detail": "MongoDB operation failed"}
    assert authenticated_client.app.state.photo_bucket.files == {}


def test_retrieve_cleans_stale_metadata_and_meal_reference(authenticated_client, database):
    created = _upload(authenticated_client).json()
    authenticated_client.post(
        "/api/meals",
        json={"preset_id": "paneer-rice", "photo_id": created["id"]},
    )
    photo = database["user_photos"].documents[0]
    authenticated_client.app.state.photo_bucket.files.clear()

    response = authenticated_client.get(created["url"])

    assert response.status_code == 404
    assert database["user_photos"].documents == []
    assert "photo_id" not in database["user_meals"].documents[0]
    assert photo["user_id"] == TEST_USER_ID


def test_startup_reconciliation_removes_gridfs_orphans_and_expired_uploads(
    database,
    authenticated_client,
):
    created = _upload(authenticated_client).json()
    bucket = authenticated_client.app.state.photo_bucket
    orphan_id = bucket.upload_from_stream(
        "orphan.png",
        _png_bytes(),
        metadata={"user_id": TEST_USER_ID, "photo_id": str(ObjectId())},
    )
    stored_photo = database["user_photos"].documents[0]
    stored_photo["created_at"] = datetime.now(UTC) - timedelta(days=9)

    reconcile_food_images(database, bucket)

    assert database["user_photos"].documents == []
    assert bucket.files == {}
    assert created["id"] == str(stored_photo["_id"])
    assert orphan_id not in bucket.files
