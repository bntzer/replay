import type { InferenceSession } from 'onnxruntime-node';
import { FACE_SIZE, alignFace, type Point } from './align.ts';
import { toGray, type RgbImage } from './image.ts';
import { laplacianVariance } from './quality.ts';
import { loadOrt } from './session.ts';

export const FACE_EMBEDDING_DIM = 128;

/** Scales a vector to length one, so that cosine similarity is a dot product. */
export function normalize(vector: Float32Array): Float32Array {
  let sum = 0;
  for (const v of vector) sum += v * v;
  const norm = Math.sqrt(sum) || 1;
  const out = new Float32Array(vector.length);
  for (let i = 0; i < vector.length; i++) out[i] = vector[i]! / norm;
  return out;
}

export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}

/** 1 - cosine similarity of two unit vectors: 0 for the same face, about 1 for strangers. */
export const cosineDistance = (a: ArrayLike<number>, b: ArrayLike<number>) => 1 - dot(a, b);

export interface FaceEmbedding {
  embedding: Float32Array;
  /** The aligned 112x112 face the embedding was made from. */
  aligned: RgbImage;
  /** Variance of the Laplacian of the aligned face: low means blurred. */
  sharpness: number;
}

/**
 * What SFace makes of one face: aligned onto the template, given to the
 * network as RGB values from 0 to 255 (OpenCV's `FaceRecognizerSF.feature`
 * swaps its BGR picture to RGB), and scaled to unit length.
 */
export async function embedFace(session: InferenceSession, image: RgbImage, landmarks: readonly Point[]): Promise<FaceEmbedding> {
  const ort = await loadOrt();
  const aligned = alignFace(image, landmarks);
  const plane = FACE_SIZE * FACE_SIZE;
  const input = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    input[i] = aligned.data[i * 3]!;
    input[plane + i] = aligned.data[i * 3 + 1]!;
    input[2 * plane + i] = aligned.data[i * 3 + 2]!;
  }
  const outputs = await session.run({ data: new ort.Tensor('float32', input, [1, 3, FACE_SIZE, FACE_SIZE]) });
  const raw = outputs.fc1!.data as Float32Array;
  return {
    embedding: normalize(raw),
    aligned,
    sharpness: laplacianVariance(toGray(aligned), FACE_SIZE, FACE_SIZE),
  };
}
