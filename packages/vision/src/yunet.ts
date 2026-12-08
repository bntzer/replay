import type { InferenceSession } from 'onnxruntime-node';
import type { Point } from './align.ts';
import { fitRgb, type RgbImage } from './image.ts';
import { loadOrt } from './session.ts';

export interface DetectedFace {
  /** Pixels in the picture that was passed in. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Image-left eye, image-right eye, nose tip, image-left and image-right mouth corners. */
  landmarks: Point[];
  /** 0 to 1. */
  score: number;
}

export interface DetectOptions {
  scoreThreshold?: number;
  nmsThreshold?: number;
  /**
   * The long side of each size the picture is searched at. YuNet sees faces
   * from about 10 pixels up to a few hundred, so a small size finds faces that
   * fill the frame and a large one finds the faces in a crowd.
   */
  sizes?: readonly number[];
}

export const DEFAULT_DETECT_SIZES = [640, 1600] as const;
const STRIDES = [8, 16, 32] as const;

export function iou(a: DetectedFace, b: DetectedFace): number {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  const overlap = Math.max(0, right - left) * Math.max(0, bottom - top);
  const union = a.width * a.height + b.width * b.height - overlap;
  return union > 0 ? overlap / union : 0;
}

/** Keeps the best of each group of overlapping detections. */
export function suppress(faces: DetectedFace[], threshold: number): DetectedFace[] {
  const sorted = [...faces].sort((p, q) => q.score - p.score);
  const kept: DetectedFace[] = [];
  for (const face of sorted) {
    if (kept.every((other) => iou(face, other) <= threshold)) kept.push(face);
  }
  return kept;
}

/** Runs YuNet once, on the picture as given. Decoding follows OpenCV's `FaceDetectorYN` (2023mar). */
async function detectAtSize(session: InferenceSession, image: RgbImage, scoreThreshold: number): Promise<DetectedFace[]> {
  const ort = await loadOrt();
  // The network halves the picture five times, so it is padded with black to a multiple of 32.
  const padW = Math.ceil(image.width / 32) * 32;
  const padH = Math.ceil(image.height / 32) * 32;
  const plane = padW * padH;
  const input = new Float32Array(3 * plane);
  const { data, width, height } = image;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * 3;
      const to = y * padW + x;
      // Blue, green, red: OpenCV's order.
      input[to] = data[from + 2]!;
      input[plane + to] = data[from + 1]!;
      input[2 * plane + to] = data[from]!;
    }
  }
  const outputs = await session.run({ input: new ort.Tensor('float32', input, [1, 3, padH, padW]) });

  const faces: DetectedFace[] = [];
  for (const stride of STRIDES) {
    const cls = outputs[`cls_${stride}`]!.data as Float32Array;
    const obj = outputs[`obj_${stride}`]!.data as Float32Array;
    const bbox = outputs[`bbox_${stride}`]!.data as Float32Array;
    const kps = outputs[`kps_${stride}`]!.data as Float32Array;
    const cols = padW / stride;
    const rows = padH / stride;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const score = Math.sqrt(Math.min(1, Math.max(0, cls[i]!)) * Math.min(1, Math.max(0, obj[i]!)));
        if (score < scoreThreshold) continue;
        const cx = (c + bbox[i * 4]!) * stride;
        const cy = (r + bbox[i * 4 + 1]!) * stride;
        const w = Math.exp(bbox[i * 4 + 2]!) * stride;
        const h = Math.exp(bbox[i * 4 + 3]!) * stride;
        const landmarks: Point[] = [];
        for (let n = 0; n < 5; n++) {
          landmarks.push({ x: (kps[i * 10 + 2 * n]! + c) * stride, y: (kps[i * 10 + 2 * n + 1]! + r) * stride });
        }
        faces.push({ x: cx - w / 2, y: cy - h / 2, width: w, height: h, landmarks, score });
      }
    }
  }
  return faces;
}

/** Every face in the picture, in its own pixel coordinates, best first. */
export async function detectFaces(session: InferenceSession, image: RgbImage, options: DetectOptions = {}): Promise<DetectedFace[]> {
  const scoreThreshold = options.scoreThreshold ?? 0.6;
  const sizes = options.sizes ?? DEFAULT_DETECT_SIZES;
  const all: DetectedFace[] = [];
  const longSide = Math.max(image.width, image.height);
  const seen = new Set<number>();
  for (const size of sizes) {
    const { image: scaled, scale } = await fitRgb(image, size);
    // A picture smaller than a size is searched once, at its own size.
    if (seen.has(scaled.width)) continue;
    seen.add(scaled.width);
    for (const face of await detectAtSize(session, scaled, scoreThreshold)) {
      all.push({
        x: face.x / scale,
        y: face.y / scale,
        width: face.width / scale,
        height: face.height / scale,
        landmarks: face.landmarks.map((p) => ({ x: p.x / scale, y: p.y / scale })),
        score: face.score,
      });
    }
    if (longSide <= size) break;
  }
  return suppress(all, options.nmsThreshold ?? 0.3);
}
