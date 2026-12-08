/** Pixels as tightly packed RGB bytes, top row first. */
export interface RgbImage {
  data: Uint8Array;
  width: number;
  height: number;
}

type Sharp = import('sharp').Sharp;

async function sharpOf(source: string | Uint8Array): Promise<Sharp> {
  const { default: sharp } = await import('sharp');
  return sharp(source, { failOn: 'none' });
}

/**
 * Reads a JPEG, PNG or the like into RGB, turned the way the camera was held
 * and, when `maxLongSide` is given, shrunk to fit it.
 */
export async function loadRgb(source: string | Uint8Array, maxLongSide?: number): Promise<RgbImage> {
  let image = (await sharpOf(source)).rotate().flatten({ background: '#ffffff' });
  if (maxLongSide) image = image.resize({ width: maxLongSide, height: maxLongSide, fit: 'inside', withoutEnlargement: true });
  const { data, info } = await image.removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height };
}

/** The same picture at another size. Aspect ratio is not kept unless the caller keeps it. */
export async function resizeRgb(
  image: RgbImage,
  width: number,
  height: number,
  kernel: 'linear' | 'cubic' | 'lanczos3' = 'linear',
): Promise<RgbImage> {
  if (width === image.width && height === image.height) return image;
  const { default: sharp } = await import('sharp');
  const { data, info } = await sharp(image.data, { raw: { width: image.width, height: image.height, channels: 3 } })
    .resize({ width, height, fit: 'fill', kernel })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height };
}

/** Shrinks to fit `longSide`, keeping the shape. Returns the factor applied. */
export async function fitRgb(image: RgbImage, longSide: number): Promise<{ image: RgbImage; scale: number }> {
  const scale = Math.min(1, longSide / Math.max(image.width, image.height));
  if (scale === 1) return { image, scale };
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  return { image: await resizeRgb(image, width, height, 'linear'), scale: width / image.width };
}

/** Luminance (Rec. 601), one byte per pixel. */
export function toGray(image: RgbImage): Uint8Array {
  const gray = new Uint8Array(image.width * image.height);
  const { data } = image;
  for (let i = 0, j = 0; i < gray.length; i++, j += 3) {
    gray[i] = (data[j]! * 299 + data[j + 1]! * 587 + data[j + 2]! * 114 + 500) / 1000;
  }
  return gray;
}

/** A rectangle cut out of the picture, clamped to it. Coordinates in pixels. */
export function cropRgb(image: RgbImage, x: number, y: number, width: number, height: number): RgbImage {
  const left = Math.max(0, Math.floor(x));
  const top = Math.max(0, Math.floor(y));
  const right = Math.min(image.width, Math.ceil(x + width));
  const bottom = Math.min(image.height, Math.ceil(y + height));
  const w = Math.max(1, right - left);
  const h = Math.max(1, bottom - top);
  const data = new Uint8Array(w * h * 3);
  for (let row = 0; row < h; row++) {
    const from = ((top + row) * image.width + left) * 3;
    data.set(image.data.subarray(from, from + w * 3), row * w * 3);
  }
  return { data, width: w, height: h };
}

/** The side of the square face pictures kept for the apps. */
export const FACE_CROP_SIZE = 192;
/** How much of the head and shoulders around the detected face the picture shows. */
const FACE_CROP_MARGIN = 1.7;

/** A square around a face, moved inward at the picture's edges rather than squashed. Box in fractions of the picture. */
export async function cropFace(image: RgbImage, box: readonly [number, number, number, number], size = FACE_CROP_SIZE): Promise<RgbImage> {
  const side = Math.min(image.width, image.height, Math.max(box[2] * image.width, box[3] * image.height) * FACE_CROP_MARGIN);
  const centreX = (box[0] + box[2] / 2) * image.width;
  const centreY = (box[1] + box[3] / 2) * image.height;
  const left = Math.min(Math.max(0, centreX - side / 2), image.width - side);
  const top = Math.min(Math.max(0, centreY - side / 2), image.height - side);
  const square = cropRgb(image, left, top, side, side);
  const edge = Math.min(square.width, square.height);
  return resizeRgb(edge === square.width && edge === square.height ? square : cropRgb(square, 0, 0, edge, edge), size, size, 'cubic');
}

/** Encodes as a JPEG, for face thumbnails and debugging. */
export async function encodeJpeg(image: RgbImage, quality = 80): Promise<Buffer> {
  const { default: sharp } = await import('sharp');
  return sharp(image.data, { raw: { width: image.width, height: image.height, channels: 3 } })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer();
}
