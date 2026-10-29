/**
 * Geometry of the avatar crop dialog. Everything is expressed in units of the crop square
 * (its side is 1), so the same state drives the large editing stage and the small live
 * previews alike, whatever their size on screen.
 *
 * The image is laid out from its top-left corner at (`x`, `y`), scaled so that its shorter
 * side spans `zoom` crop squares: at zoom 1 it just covers the square, as `object-fit:
 * cover` would. It must always cover the square — no empty band in the exported photo.
 */
export interface CropState {
  zoom: number;
  x: number;
  y: number;
}

export interface ImageSize {
  width: number;
  height: number;
}

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;

/** Side of the exported square, in px: plenty for the largest avatar (64 px, 3x screens). */
export const OUTPUT_SIZE = 512;

/** Displayed size of the image, in crop-square units. */
function displayedSize(image: ImageSize, zoom: number): ImageSize {
  const shorter = Math.min(image.width, image.height);
  return { width: (image.width / shorter) * zoom, height: (image.height / shorter) * zoom };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Pulls the image back so that it covers the crop square, and the zoom into its bounds. */
export function clampCrop(image: ImageSize, crop: CropState): CropState {
  const zoom = clamp(crop.zoom, MIN_ZOOM, MAX_ZOOM);
  const size = displayedSize(image, zoom);
  return {
    zoom,
    x: clamp(crop.x, 1 - size.width, 0),
    y: clamp(crop.y, 1 - size.height, 0),
  };
}

/** Starting point: the image centred, just covering the square. */
export function initialCrop(image: ImageSize): CropState {
  const size = displayedSize(image, MIN_ZOOM);
  return { zoom: MIN_ZOOM, x: (1 - size.width) / 2, y: (1 - size.height) / 2 };
}

/** Changes the zoom around the centre of the square: the point under it stays put. */
export function zoomTo(image: ImageSize, crop: CropState, zoom: number): CropState {
  const bounded = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
  const before = displayedSize(image, crop.zoom);
  const after = displayedSize(image, bounded);
  const cx = (0.5 - crop.x) / before.width;
  const cy = (0.5 - crop.y) / before.height;
  return clampCrop(image, {
    zoom: bounded,
    x: 0.5 - cx * after.width,
    y: 0.5 - cy * after.height,
  });
}

export function moveBy(image: ImageSize, crop: CropState, dx: number, dy: number): CropState {
  return clampCrop(image, { ...crop, x: crop.x + dx, y: crop.y + dy });
}

/** The part of the source image (in its own pixels) that the crop square shows. */
export function sourceRect(image: ImageSize, crop: CropState) {
  const size = displayedSize(image, crop.zoom);
  return {
    sx: (-crop.x / size.width) * image.width,
    sy: (-crop.y / size.height) * image.height,
    side: image.width / size.width,
  };
}

/** CSS placing the image inside a crop square of any size (percentages of its side). */
export function imageStyle(image: ImageSize, crop: CropState) {
  const size = displayedSize(image, crop.zoom);
  return {
    left: `${crop.x * 100}%`,
    top: `${crop.y * 100}%`,
    width: `${size.width * 100}%`,
    height: `${size.height * 100}%`,
  };
}
