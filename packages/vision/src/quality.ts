import { fitRgb, resizeRgb, toGray, type RgbImage } from './image.ts';

/** Variance of the 4-neighbour Laplacian: how much fine detail there is. A standard blur measure. */
export function laplacianVariance(gray: Uint8Array, width: number, height: number): number {
  if (width < 3 || height < 3) return 0;
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const v = gray[i - 1]! + gray[i + 1]! + gray[i - width]! + gray[i + width]! - 4 * gray[i]!;
      sum += v;
      sumSq += v * v;
      n++;
    }
  }
  const mean = sum / n;
  return sumSq / n - mean * mean;
}

/**
 * A 64-bit difference hash as 16 hex digits: each bit says whether a pixel of
 * a 9x8 greyscale copy is brighter than its right-hand neighbour. Copies of
 * one picture at any size or compression differ in only a few bits.
 */
export async function dHash(image: RgbImage): Promise<string> {
  const small = toGray(await resizeRgb(image, 9, 8, 'linear'));
  let hex = '';
  for (let row = 0; row < 8; row++) {
    let byte = 0;
    for (let col = 0; col < 8; col++) {
      byte = (byte << 1) | (small[row * 9 + col]! > small[row * 9 + col + 1]! ? 1 : 0);
    }
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

/** How many bits two hashes differ in. */
export function hammingDistance(a: string, b: string): number {
  let distance = 0;
  for (let i = 0; i < a.length; i += 8) {
    let x = (parseInt(a.slice(i, i + 8), 16) ^ parseInt(b.slice(i, i + 8), 16)) >>> 0;
    while (x) {
      x &= x - 1;
      distance++;
    }
  }
  return distance;
}

export interface PhotoQuality {
  /** Laplacian variance at 512 pixels on the long side, so it does not depend on resolution. */
  sharpness: number;
  /** Mean luminance, 0 to 255. */
  brightness: number;
  /** Standard deviation of luminance. Near zero for a blank or black frame. */
  contrast: number;
  /** Share of pixels that are nearly black, and nearly white. */
  dark: number;
  bright: number;
  dhash: string;
}

export const QUALITY_LONG_SIDE = 512;

export async function measureQuality(image: RgbImage): Promise<PhotoQuality> {
  const { image: small } = await fitRgb(image, QUALITY_LONG_SIDE);
  const gray = toGray(small);
  let sum = 0;
  let sumSq = 0;
  let dark = 0;
  let bright = 0;
  for (const v of gray) {
    sum += v;
    sumSq += v * v;
    if (v < 16) dark++;
    if (v > 240) bright++;
  }
  const n = gray.length;
  const mean = sum / n;
  const round = (v: number, places = 1) => Math.round(v * 10 ** places) / 10 ** places;
  return {
    sharpness: round(laplacianVariance(gray, small.width, small.height)),
    brightness: round(mean),
    contrast: round(Math.sqrt(Math.max(0, sumSq / n - mean * mean))),
    dark: round(dark / n, 3),
    bright: round(bright / n, 3),
    dhash: await dHash(image),
  };
}
