import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_FOOD_IMAGE_MAX_BYTES, validateFoodImageFile } from './foodImage.js';

test('client food image validation accepts supported image MIME types', () => {
  for (const type of ['image/jpeg', 'image/png', 'image/webp']) {
    assert.equal(validateFoodImageFile({ type, size: 100 }), '');
  }
});

test('client food image validation rejects unsupported types and oversized files', () => {
  assert.match(validateFoodImageFile({ type: 'image/svg+xml', size: 100 }), /JPEG, PNG, or WEBP/);
  assert.match(validateFoodImageFile({ type: 'image/png', size: DEFAULT_FOOD_IMAGE_MAX_BYTES + 1 }), /10 MB or smaller/);
  assert.match(validateFoodImageFile(null), /Choose an image file/);
});
