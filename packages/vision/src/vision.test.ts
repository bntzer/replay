import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FACE_TEMPLATE, alignFace, fitSimilarity } from './align.ts';
import { analyzeFaces, faceInBox } from './analyze.ts';
import { loadRgb, type RgbImage } from './image.ts';
import { MODELS, defaultModelDir } from './models.ts';
import { dHash, hammingDistance, laplacianVariance } from './quality.ts';
import { dot } from './sface.ts';
import { canonicalizeText, siglipCosineFor, siglipProbability } from './siglip.ts';
import { Vision } from './vision.ts';
import { suppress, type DetectedFace } from './yunet.ts';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');

describe('alignment', () => {
  it('finds the turn, scale and shift between two sets of landmarks', () => {
    const angle = 0.3;
    const scale = 2.5;
    const moved = FACE_TEMPLATE.map(({ x, y }) => ({
      x: scale * (Math.cos(angle) * x - Math.sin(angle) * y) + 40,
      y: scale * (Math.sin(angle) * x + Math.cos(angle) * y) - 7,
    }));
    const fit = fitSimilarity(FACE_TEMPLATE, moved);
    expect(fit.a).toBeCloseTo(scale * Math.cos(angle), 6);
    expect(fit.b).toBeCloseTo(scale * Math.sin(angle), 6);
    expect(fit.tx).toBeCloseTo(40, 6);
    expect(fit.ty).toBeCloseTo(-7, 6);
  });

  it('cuts out an already aligned face unchanged', () => {
    const image: RgbImage = { width: 112, height: 112, data: new Uint8Array(112 * 112 * 3).map((_, i) => i % 251) };
    const aligned = alignFace(image, FACE_TEMPLATE);
    expect(Buffer.from(aligned.data).equals(Buffer.from(image.data))).toBe(true);
  });
});

describe('detection', () => {
  const face = (x: number, score: number): DetectedFace => ({ x, y: 0, width: 10, height: 10, landmarks: [], score });

  it('keeps the best of overlapping boxes', () => {
    const kept = suppress([face(0, 0.7), face(1, 0.9), face(50, 0.8)], 0.3);
    expect(kept.map((f) => f.score)).toEqual([0.9, 0.8]);
  });
});

describe('picture measures', () => {
  it('finds detail in a sharp picture and none in a flat one', () => {
    const flat = new Uint8Array(64 * 64).fill(128);
    const checks = flat.map((_, i) => ((i % 64) + Math.floor(i / 64)) % 2 ? 255 : 0);
    expect(laplacianVariance(flat, 64, 64)).toBe(0);
    expect(laplacianVariance(checks, 64, 64)).toBeGreaterThan(1000);
  });

  it('gives near-identical hashes to a picture and a smaller copy of it', async () => {
    const photo = await loadRgb(path.join(FIXTURES, 'apollo11.jpg'));
    const small = await loadRgb(path.join(FIXTURES, 'apollo11.jpg'), 300);
    const other = await loadRgb(path.join(FIXTURES, 'sts135.jpg'));
    expect(hammingDistance(await dHash(photo), await dHash(small))).toBeLessThanOrEqual(4);
    expect(hammingDistance(await dHash(photo), await dHash(other))).toBeGreaterThan(16);
  });
});

describe('text', () => {
  it('prepares text as SigLIP was trained on', () => {
    expect(canonicalizeText("  Grandma's   80th Birthday! ")).toBe('grandmas 80th birthday');
  });

  it('turns a probability into the cosine that gives it, and back', () => {
    expect(siglipProbability(siglipCosineFor(0.25))).toBeCloseTo(0.25, 6);
  });
});

const modelsPresent = Object.values(MODELS).every((model) => existsSync(path.join(defaultModelDir(), model.file)));

/** Needs the model files: see `ensureModel`. Skipped when they are not in the model folder. */
describe.skipIf(!modelsPresent)('models', () => {
  const vision = new Vision();

  it('finds the same faces as OpenCV and describes them the same way', async () => {
    const reference = JSON.parse(await readFile(path.join(FIXTURES, 'opencv-reference.json'), 'utf8')) as Record<
      string,
      { faces: Array<{ box: number[]; score: number; embedding: number[] }> }
    >;
    for (const [name, expected] of Object.entries(reference)) {
      const image = await loadRgb(path.join(FIXTURES, name));
      // OpenCV looked at the whole picture at once, so this does too.
      const faces = await vision.detectFaces(image, { sizes: [Math.max(image.width, image.height)] });
      expect(faces).toHaveLength(expected.faces.length);
      for (const want of expected.faces) {
        const got = faces.find((f) => Math.abs(f.x - want.box[0]!) < 2 && Math.abs(f.y - want.box[1]!) < 2);
        expect(got, `${name} face at ${want.box.join(',')}`).toBeDefined();
        expect(got!.score).toBeCloseTo(want.score, 2);
        const { embedding } = await vision.embedFace(image, got!.landmarks);
        expect(dot(embedding, want.embedding)).toBeGreaterThan(0.995);
      }
    }
  }, 60_000);

  it('finds the face in a box drawn loosely around it, and nothing in a box around none', async () => {
    const image = await loadRgb(path.join(FIXTURES, 'apollo11.jpg'));
    const [known] = await analyzeFaces(vision, [{ image, sec: null }]);
    expect(known).toBeDefined();
    const [x, y, w, h] = known!.box;
    const drawn = await faceInBox(vision, image, [x - w * 0.15, y - h * 0.1, w * 1.3, h * 1.25]);
    expect(drawn).not.toBeNull();
    expect(dot(drawn!.embedding, known!.embedding)).toBeGreaterThan(0.9);
    expect(await faceInBox(vision, image, [0.01, 0.01, 0.05, 0.05])).toBeNull();
  }, 60_000);

  it('matches pictures to what is in them', async () => {
    const [photo] = await vision.embedImages([await loadRgb(path.join(FIXTURES, 'sts135.jpg'))]);
    const [astronauts, dog] = await vision.embedTexts(['astronauts posing for a portrait', 'a dog on a beach']);
    expect(siglipProbability(dot(photo!, astronauts!))).toBeGreaterThan(0.5);
    expect(siglipProbability(dot(photo!, dog!))).toBeLessThan(0.01);
  }, 60_000);
});
