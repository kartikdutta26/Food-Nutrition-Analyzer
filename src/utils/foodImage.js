export const DEFAULT_FOOD_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const configuredMaxBytes = Number(import.meta.env?.VITE_MAX_IMAGE_UPLOAD_BYTES);
export const FOOD_IMAGE_MAX_BYTES = Number.isSafeInteger(configuredMaxBytes)
  && configuredMaxBytes > 0
  ? configuredMaxBytes
  : DEFAULT_FOOD_IMAGE_MAX_BYTES;

const SUPPORTED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

/** Client-side convenience check; the backend decodes and validates the bytes. */
export function validateFoodImageFile(file, maxBytes = FOOD_IMAGE_MAX_BYTES) {
  if (!file || typeof file.size !== 'number') return 'Choose an image file to upload.';
  if (file.type && !SUPPORTED_IMAGE_TYPES.has(file.type)) {
    return 'Choose a JPEG, PNG, or WEBP image.';
  }
  if (file.size > maxBytes) {
    const maxMegabytes = Number((maxBytes / (1024 * 1024)).toFixed(2));
    return `The image must be ${maxMegabytes} MB or smaller.`;
  }
  return '';
}
