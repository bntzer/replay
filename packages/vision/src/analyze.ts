import type { QualityFacts } from '@replay/shared';
import { cropRgb, type RgbImage } from './image.ts';
import { measureQuality } from './quality.ts';
import { cosineDistance, normalize } from './sface.ts';
import type { Vision } from './vision.ts';
import { iou, type DetectedFace } from './yunet.ts';

/** A picture to analyse: a photo's screen copy, or one frame of a video and when it was. */
export interface Picture {
  image: RgbImage;
  sec: number | null;
}

/** Which faces count, as measured on the family library. */
export const FACE_QUALITY = {
  /** Faces narrower than this are not kept at all: a crowd's specks. */
  minKeepSize: 20,
  /**
   * Good enough to found or shape a person. Clear faces scored 0.75 and up,
   * were 40 pixels across or more and had sharpness over 40; background blurs
   * stayed under 30, and hands and patterns that fooled the detector under 0.7.
   */
  minClusterScore: 0.75,
  minClusterSize: 40,
  minClusterSharpness: 40,
  /**
   * Looking towards the camera, from where the nose sits between the eyes
   * (0 is straight on, 0.5 under one eye) and how far apart the eyes are
   * across the face. Profiles, the backs of heads, and blankets and costumes
   * the detector took for faces fell outside these; a face looking down
   * sometimes does too. Turned-away faces look like one another more than
   * like whoever they are, and grouped into strangers.
   */
  maxTurn: 0.35,
  minEyeSpan: 0.33,
} as const;

/** Frames of one face in a video belong to one track when this close: the burst gate from Chatbooks. */
export const TRACK_DISTANCE = 0.45;

export interface FoundFace {
  /** Left, top, width, height as fractions of the picture. */
  box: [number, number, number, number];
  /** Five x, y pairs as fractions. */
  landmarks: number[];
  embedding: Float32Array;
  score: number;
  sharpness: number;
  size: number;
  /** Videos: the frame the face is best seen in, and every frame it appears in. */
  frameSec: number | null;
  seenAt: number[];
  clusterable: boolean;
}

const round = (v: number, places = 4) => Math.round(v * 10 ** places) / 10 ** places;

/**
 * How a face is turned, from its eyes and nose measured across its own box,
 * so the shape of the picture and which way up the head is do not matter.
 */
export function facePose(face: Pick<FoundFace, 'box' | 'landmarks'>): { turn: number; eyeSpan: number } {
  const [bx, by, bw, bh] = face.box;
  const l = face.landmarks;
  const at = (i: number) => [(l[2 * i]! - bx) / bw, (l[2 * i + 1]! - by) / bh] as const;
  const [eyeA, eyeB, nose] = [at(0), at(1), at(2)];
  const across = [eyeB[0] - eyeA[0], eyeB[1] - eyeA[1]] as const;
  const eyeSpan = Math.hypot(across[0], across[1]);
  if (!(eyeSpan > 0)) return { turn: Infinity, eyeSpan: 0 };
  const offset = [nose[0] - (eyeA[0] + eyeB[0]) / 2, nose[1] - (eyeA[1] + eyeB[1]) / 2] as const;
  return { turn: Math.abs(offset[0] * across[0] + offset[1] * across[1]) / eyeSpan ** 2, eyeSpan };
}

export const facesCamera = (face: Pick<FoundFace, 'box' | 'landmarks'>) => {
  const { turn, eyeSpan } = facePose(face);
  return turn <= FACE_QUALITY.maxTurn && eyeSpan >= FACE_QUALITY.minEyeSpan;
};

export const isClusterable = (face: Pick<FoundFace, 'score' | 'size' | 'sharpness' | 'box' | 'landmarks'>) =>
  face.score >= FACE_QUALITY.minClusterScore &&
  face.size >= FACE_QUALITY.minClusterSize &&
  face.sharpness >= FACE_QUALITY.minClusterSharpness &&
  facesCamera(face);

/** Every face in a picture. Sizes are in the picture's own pixels: a small scan holds no more of a face than that. */
async function facesIn(vision: Vision, picture: Picture): Promise<FoundFace[]> {
  const { image } = picture;
  const found: FoundFace[] = [];
  for (const face of await vision.detectFaces(image)) {
    const size = face.width;
    if (size < FACE_QUALITY.minKeepSize) continue;
    const { embedding, sharpness } = await vision.embedFace(image, face.landmarks);
    const facts = {
      box: [face.x / image.width, face.y / image.height, face.width / image.width, face.height / image.height].map((v) => round(v)) as FoundFace['box'],
      landmarks: face.landmarks.flatMap((p) => [round(p.x / image.width), round(p.y / image.height)]),
      embedding,
      score: round(face.score, 3),
      sharpness: Math.round(sharpness),
      size: Math.round(size),
      frameSec: picture.sec,
      seenAt: picture.sec === null ? [] : [picture.sec],
    };
    found.push({ ...facts, clusterable: isClusterable(facts) });
  }
  return found;
}

/** How good a sighting is, to pick the frame a video's face is shown from. */
const sightingScore = (face: FoundFace) => face.score * Math.min(face.size, 300) * Math.min(face.sharpness, 500);

/**
 * Joins the sightings of one person across a video's frames into one face:
 * the embeddings are averaged (a far better sample of the person than any one
 * frame), and the face is shown from its best frame. Two faces in the same
 * frame are never joined.
 */
export function trackFaces(sightings: readonly FoundFace[]): FoundFace[] {
  interface Track { faces: FoundFace[]; sum: Float32Array; frames: Set<number | null> }
  const tracks: Track[] = [];
  for (const face of sightings) {
    let best: Track | null = null;
    let bestDistance = TRACK_DISTANCE;
    for (const track of tracks) {
      if (track.frames.has(face.frameSec)) continue;
      const d = cosineDistance(face.embedding, normalize(track.sum));
      if (d < bestDistance) {
        best = track;
        bestDistance = d;
      }
    }
    if (best) {
      best.faces.push(face);
      best.frames.add(face.frameSec);
      for (let i = 0; i < face.embedding.length; i++) best.sum[i]! += face.embedding[i]!;
    } else {
      tracks.push({ faces: [face], sum: Float32Array.from(face.embedding), frames: new Set([face.frameSec]) });
    }
  }
  return tracks.map((track) => {
    const shown = track.faces.reduce((a, b) => (sightingScore(b) > sightingScore(a) ? b : a));
    return {
      ...shown,
      embedding: normalize(track.sum),
      seenAt: track.faces.flatMap((f) => f.seenAt).sort((a, b) => a - b),
      clusterable: track.faces.some((f) => f.clusterable),
    };
  });
}

/** The faces of a photo, or the tracked faces of a video's frames. */
export async function analyzeFaces(vision: Vision, pictures: readonly Picture[]): Promise<FoundFace[]> {
  const sightings: FoundFace[] = [];
  for (const picture of pictures) sightings.push(...(await facesIn(vision, picture)));
  if (pictures.length === 1 && pictures[0]!.sec === null) return sightings;
  return trackFaces(sightings);
}

/** How far past a drawn box to look for the face in it: people draw loosely. */
const DRAWN_MARGIN = 0.25;

/**
 * The face inside a box a person drew around one, so a face the detector
 * missed can still be recognised. Looked for in a little more than the box,
 * with the bar lowered since a person says there is a face there. Null when
 * there is none to see, such as the back of a head.
 */
export async function faceInBox(vision: Vision, image: RgbImage, box: readonly [number, number, number, number]): Promise<FoundFace | null> {
  const [bx, by, bw, bh] = box;
  const left = Math.max(0, Math.floor((bx - bw * DRAWN_MARGIN) * image.width));
  const top = Math.max(0, Math.floor((by - bh * DRAWN_MARGIN) * image.height));
  const right = Math.min(image.width, Math.ceil((bx + bw * (1 + DRAWN_MARGIN)) * image.width));
  const bottom = Math.min(image.height, Math.ceil((by + bh * (1 + DRAWN_MARGIN)) * image.height));
  if (right - left < 8 || bottom - top < 8) return null;
  const crop = cropRgb(image, left, top, right - left, bottom - top);
  const drawn = { x: bx * image.width, y: by * image.height, width: bw * image.width, height: bh * image.height };
  let best: { face: DetectedFace; overlap: number } | null = null;
  for (const found of await vision.detectFaces(crop, { scoreThreshold: 0.5, sizes: [320, 640] })) {
    const face = { ...found, x: found.x + left, y: found.y + top, landmarks: found.landmarks.map((p) => ({ x: p.x + left, y: p.y + top })) };
    const centreX = face.x + face.width / 2;
    const centreY = face.y + face.height / 2;
    if (centreX < drawn.x || centreX > drawn.x + drawn.width || centreY < drawn.y || centreY > drawn.y + drawn.height) continue;
    const overlap = iou(face, { ...drawn, landmarks: [], score: 1 });
    if (!best || overlap > best.overlap) best = { face, overlap };
  }
  if (!best) return null;
  const { face } = best;
  const { embedding, sharpness } = await vision.embedFace(image, face.landmarks);
  const facts = {
    box: [face.x / image.width, face.y / image.height, face.width / image.width, face.height / image.height].map((v) => round(v)) as FoundFace['box'],
    landmarks: face.landmarks.flatMap((p) => [round(p.x / image.width), round(p.y / image.height)]),
    embedding,
    score: round(face.score, 3),
    sharpness: Math.round(sharpness),
    size: Math.round(face.width),
    frameSec: null,
    seenAt: [],
  };
  return { ...facts, clusterable: isClusterable(facts) };
}

export interface ClipResult {
  /** The whole item: the photo, or the mean of a video's frames. */
  embedding: Float32Array;
  /** One per picture, in order, for a video's moments. */
  perPicture: Float32Array[];
}

const EMBED_BATCH = 8;

export async function analyzeClip(vision: Vision, pictures: readonly Picture[]): Promise<ClipResult> {
  const perPicture: Float32Array[] = [];
  for (let i = 0; i < pictures.length; i += EMBED_BATCH) {
    perPicture.push(...(await vision.embedImages(pictures.slice(i, i + EMBED_BATCH).map((p) => p.image))));
  }
  if (perPicture.length === 0) throw new Error('nothing to embed');
  const sum = new Float32Array(perPicture[0]!.length);
  for (const e of perPicture) for (let i = 0; i < e.length; i++) sum[i]! += e[i]!;
  return { embedding: normalize(sum), perPicture };
}

/**
 * Quality of the picture shown for the item. For a video, darkness and
 * blankness are averaged over its frames, so a clip that is black throughout
 * counts as dark while one with a dark poster does not.
 */
export async function analyzeQuality(shown: RgbImage, frames: readonly Picture[] = []): Promise<QualityFacts> {
  const facts = await measureQuality(shown);
  if (frames.length === 0) return facts;
  const each = await Promise.all(frames.map((frame) => measureQuality(frame.image)));
  const mean = (pick: (q: QualityFacts) => number) => Math.round((each.reduce((s, q) => s + pick(q), 0) / each.length) * 1000) / 1000;
  return { ...facts, dark: mean((q) => q.dark), contrast: mean((q) => q.contrast), brightness: mean((q) => q.brightness) };
}

/**
 * The frame to show for a video: the one with the most, clearest faces, or
 * failing that the sharpest frame that is neither dark nor blank.
 */
export async function choosePosterFrame(frames: readonly Picture[], faces: readonly FoundFace[]): Promise<number | null> {
  if (frames.length === 0) return null;
  const faceScore = new Map<number, number>();
  for (const face of faces) {
    for (const sec of face.seenAt) faceScore.set(sec, (faceScore.get(sec) ?? 0) + (face.clusterable ? 1 : 0.2));
  }
  let best: { sec: number; score: number } | null = null;
  for (const frame of frames) {
    if (frame.sec === null) continue;
    const q = await measureQuality(frame.image);
    if (q.dark > 0.6 || q.contrast < 12) continue;
    const score = (faceScore.get(frame.sec) ?? 0) * 1000 + Math.min(q.sharpness, 800);
    if (!best || score > best.score) best = { sec: frame.sec, score };
  }
  return best?.sec ?? null;
}
