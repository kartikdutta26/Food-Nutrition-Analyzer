from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, HttpUrl


class FoodPhotoResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    image_url: HttpUrl
    photographer_name: str
    photographer_profile_url: HttpUrl
    attribution_url: HttpUrl


class FoodImageResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    filename: str = Field(min_length=1, max_length=80)
    content_type: str
    size_bytes: int = Field(gt=0)
    created_at: datetime
    url: str
