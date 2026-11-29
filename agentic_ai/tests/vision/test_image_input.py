from io import BytesIO

from PIL import Image, __version__ as pillow_version
import pytest

from agentic_ai.tools.image_input import preprocess_image


@pytest.mark.parametrize("image_format", ["JPEG", "PNG"])
def test_decode_uses_runtime_pillow_and_strips_source_metadata(tmp_path, image_format):
    source = tmp_path / ("private.jpg" if image_format == "JPEG" else "private.png")
    exif = Image.Exif()
    exif[270] = "private description"
    with Image.new("RGB", (17, 11), (27, 51, 90)) as image:
        image.save(source, format=image_format, exif=exif)
    original = source.read_bytes()

    result = preprocess_image(source, image_id="synthetic-a")

    assert source.read_bytes() == original
    assert result.decoder_version == pillow_version
    assert result.image.width == 17
    assert result.image.height == 11
    assert result.preprocessing.metadata_removed is True
    assert b"private description" not in result.processed_bytes
    with Image.open(BytesIO(result.processed_bytes)) as processed:
        assert processed.format == "PNG"
        assert processed.mode == "RGB"
        assert processed.size == (17, 11)
        assert not processed.info
        assert not processed.getexif()
