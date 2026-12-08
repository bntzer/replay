import type { RgbImage } from './image.ts';

export interface Point {
  x: number;
  y: number;
}

/** Edge of the square face SFace reads. */
export const FACE_SIZE = 112;

/**
 * Where the eyes, nose tip and mouth corners sit in a 112x112 face, as
 * recognisers of the ArcFace family were trained (and as OpenCV's
 * `FaceRecognizerSF.alignCrop` places them). Image left first.
 */
export const FACE_TEMPLATE: readonly Point[] = [
  { x: 38.2946, y: 51.6963 },
  { x: 73.5318, y: 51.5014 },
  { x: 56.0252, y: 71.7366 },
  { x: 41.5493, y: 92.3655 },
  { x: 70.7299, y: 92.2041 },
];

/** `x' = a*x - b*y + tx`, `y' = b*x + a*y + ty`: turning, scaling and moving, never mirroring. */
export interface Similarity {
  a: number;
  b: number;
  tx: number;
  ty: number;
}

/**
 * The similarity that best carries `from` onto `to` in the least-squares
 * sense (Umeyama's, restricted to proper rotations). Treating each point as a
 * complex number z, it is the a and t minimising the sum of |a*z + t - w|^2.
 */
export function fitSimilarity(from: readonly Point[], to: readonly Point[]): Similarity {
  const n = from.length;
  let fx = 0, fy = 0, tx = 0, ty = 0;
  for (let i = 0; i < n; i++) {
    fx += from[i]!.x; fy += from[i]!.y; tx += to[i]!.x; ty += to[i]!.y;
  }
  fx /= n; fy /= n; tx /= n; ty /= n;
  let re = 0, im = 0, norm = 0;
  for (let i = 0; i < n; i++) {
    const zx = from[i]!.x - fx, zy = from[i]!.y - fy;
    const wx = to[i]!.x - tx, wy = to[i]!.y - ty;
    // w * conj(z)
    re += wx * zx + wy * zy;
    im += wy * zx - wx * zy;
    norm += zx * zx + zy * zy;
  }
  if (norm === 0) throw new Error('landmarks all fall on one point');
  const a = re / norm;
  const b = im / norm;
  return { a, b, tx: tx - (a * fx - b * fy), ty: ty - (b * fx + a * fy) };
}

/**
 * Cuts the face out, turned upright and scaled so its landmarks land on the
 * template. Sampled bilinearly with black outside the picture, as OpenCV's
 * `warpAffine` does, so the result matches what SFace was tested with.
 */
export function alignFace(image: RgbImage, landmarks: readonly Point[], size = FACE_SIZE): RgbImage {
  const forward = fitSimilarity(landmarks, FACE_TEMPLATE);
  // Each output pixel looks up where it came from: the inverse transform.
  const det = forward.a * forward.a + forward.b * forward.b;
  const ia = forward.a / det;
  const ib = -forward.b / det;
  const itx = -(ia * forward.tx - ib * forward.ty);
  const ity = -(ib * forward.tx + ia * forward.ty);

  const { width, height, data } = image;
  const out = new Uint8Array(size * size * 3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sx = ia * x - ib * y + itx;
      const sy = ib * x + ia * y + ity;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const dx = sx - x0;
      const dy = sy - y0;
      const o = (y * size + x) * 3;
      for (let c = 0; c < 3; c++) {
        let value = 0;
        for (let j = 0; j < 2; j++) {
          const py = y0 + j;
          if (py < 0 || py >= height) continue;
          const wy = j === 0 ? 1 - dy : dy;
          for (let i = 0; i < 2; i++) {
            const px = x0 + i;
            if (px < 0 || px >= width) continue;
            const wx = i === 0 ? 1 - dx : dx;
            value += data[(py * width + px) * 3 + c]! * wx * wy;
          }
        }
        out[o + c] = Math.min(255, Math.max(0, Math.round(value)));
      }
    }
  }
  return { data: out, width: size, height: size };
}
