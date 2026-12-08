import { describe, expect, it } from 'vitest';
import { facePose, facesCamera, isClusterable } from './analyze.ts';

/** A face in a box at (0.2, 0.1), 0.2 by 0.25 of the picture, with its eyes and nose given across the box. */
const face = (eyeA: [number, number], eyeB: [number, number], nose: [number, number]) => {
  const box: [number, number, number, number] = [0.2, 0.1, 0.2, 0.25];
  const at = ([x, y]: [number, number]) => [box[0] + x * box[2], box[1] + y * box[3]];
  return { box, landmarks: [...at(eyeA), ...at(eyeB), ...at(nose), ...at([0.35, 0.8]), ...at([0.65, 0.8])] };
};

describe('facePose', () => {
  it('sees a face straight on', () => {
    const pose = facePose(face([0.3, 0.4], [0.7, 0.4], [0.5, 0.6]));
    expect(pose.turn).toBeCloseTo(0);
    expect(pose.eyeSpan).toBeCloseTo(0.4);
    expect(facesCamera(face([0.3, 0.4], [0.7, 0.4], [0.5, 0.6]))).toBe(true);
  });

  it('sees a profile: eyes close together and the nose past them', () => {
    const profile = face([0.45, 0.4], [0.6, 0.4], [0.75, 0.6]);
    expect(facePose(profile).turn).toBeCloseTo(1.5);
    expect(facesCamera(profile)).toBe(false);
  });

  it('does not mind which way up the head is', () => {
    const sideways = face([0.4, 0.3], [0.4, 0.7], [0.6, 0.5]);
    expect(facePose(sideways).turn).toBeCloseTo(0);
    expect(facesCamera(sideways)).toBe(true);
  });

  it('turns down a face with nothing to measure', () => {
    expect(facesCamera(face([0.5, 0.4], [0.5, 0.4], [0.5, 0.6]))).toBe(false);
  });
});

describe('isClusterable', () => {
  const clear = { score: 0.9, size: 120, sharpness: 300 };
  it('takes a clear face looking at the camera', () => {
    expect(isClusterable({ ...clear, ...face([0.3, 0.4], [0.7, 0.4], [0.5, 0.6]) })).toBe(true);
  });
  it('leaves out a clear face turned away', () => {
    expect(isClusterable({ ...clear, ...face([0.3, 0.4], [0.7, 0.4], [0.68, 0.6]) })).toBe(false);
  });
});
