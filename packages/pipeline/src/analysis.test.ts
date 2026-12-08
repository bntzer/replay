import { describe, expect, it } from 'vitest';
import type { FaceDoc } from '@replay/shared';
import { normalize, trackFaces, type FoundFace } from '@replay/vision';
import { mergeFlags } from './analysis.ts';
import { boxIoU, matchFaces, type StoredFace } from './faces.ts';
import { analysisRendition, frameTimes, parseMasterPlaylist } from './frames.ts';
import { versionKey } from './ledger.ts';

const unit = (...values: number[]) => normalize(Float32Array.from(values));

const found = (box: FoundFace['box'], embedding = unit(1, 0, 0), extra: Partial<FoundFace> = {}): FoundFace => ({
  box,
  landmarks: [],
  embedding,
  score: 0.9,
  sharpness: 200,
  size: 100,
  frameSec: null,
  seenAt: [],
  clusterable: true,
  ...extra,
});

const stored = (id: string, box: FaceDoc['box'], extra: Partial<FaceDoc> = {}): StoredFace => ({
  id,
  face: {
    itemId: id.slice(0, 16),
    kind: 'photo',
    box,
    landmarks: [],
    embedding: [1, 0, 0],
    score: 0.9,
    sharpness: 200,
    size: 100,
    frameSec: null,
    seenAt: [],
    takenAt: null,
    year: null,
    personId: null,
    assignedBy: null,
    assignedByUid: null,
    distance: null,
    rejected: [],
    assigned: false,
    clusterable: true,
    source: 'detected',
    ignored: false,
    updatedAt: null,
    ...extra,
  },
});

describe('faces found again', () => {
  it('measures overlap', () => {
    expect(boxIoU([0, 0, 1, 1], [0, 0, 1, 1])).toBe(1);
    expect(boxIoU([0, 0, 1, 1], [2, 2, 1, 1])).toBe(0);
    expect(boxIoU([0, 0, 2, 1], [1, 0, 2, 1])).toBeCloseTo(1 / 3);
  });

  it('pairs a photo’s faces by where they are, best first and once each', () => {
    const matches = matchFaces(
      [stored('a-0', [0.1, 0.1, 0.2, 0.2]), stored('a-1', [0.6, 0.1, 0.2, 0.2]), stored('a-2', [0.4, 0.7, 0.1, 0.1])],
      [found([0.61, 0.1, 0.2, 0.2]), found([0.1, 0.11, 0.2, 0.2]), found([0.9, 0.9, 0.05, 0.05])],
      'photo',
    );
    expect(Object.fromEntries(matches)).toEqual({ 'a-0': 1, 'a-1': 0 });
  });

  it('never matches a face a person drew', () => {
    const matches = matchFaces([stored('a-0', [0.1, 0.1, 0.2, 0.2], { source: 'drawn' })], [found([0.1, 0.1, 0.2, 0.2])], 'photo');
    expect(matches.size).toBe(0);
  });

  it('pairs a video’s faces by who they look like', () => {
    const matches = matchFaces(
      [stored('v-0', [0.1, 0.1, 0.2, 0.2], { embedding: [0, 1, 0] })],
      [found([0.7, 0.7, 0.2, 0.2], unit(1, 0, 0)), found([0.5, 0.5, 0.2, 0.2], unit(0.1, 1, 0))],
      'video',
    );
    expect(Object.fromEntries(matches)).toEqual({ 'v-0': 1 });
  });
});

describe('video face tracks', () => {
  it('joins one person across frames and keeps two people in one frame apart', () => {
    const tracks = trackFaces([
      found([0, 0, 0.1, 0.1], unit(1, 0.05, 0), { frameSec: 1, seenAt: [1], size: 60 }),
      found([0.5, 0, 0.1, 0.1], unit(1, 0, 0.05), { frameSec: 1, seenAt: [1] }),
      found([0, 0, 0.1, 0.1], unit(1, 0.04, 0), { frameSec: 11, seenAt: [11], size: 200 }),
      found([0, 0, 0.1, 0.1], unit(0, 0, 1), { frameSec: 21, seenAt: [21] }),
    ]);
    expect(tracks).toHaveLength(3);
    const first = tracks.find((t) => t.seenAt.includes(11))!;
    expect(first.seenAt).toEqual([1, 11]);
    // Shown from the frame where it is biggest.
    expect(first.frameSec).toBe(11);
  });
});

describe('frames to look at', () => {
  it('spreads at least three and at most 360 across the video', () => {
    expect(frameTimes(6)).toEqual([1, 3, 5]);
    expect(frameTimes(100)).toHaveLength(10);
    expect(frameTimes(4 * 3600)).toHaveLength(360);
    expect(frameTimes(0)).toEqual([0]);
  });

  it('reads the renditions of a stored video and picks one no bigger than 720', () => {
    const video = parseMasterPlaylist(
      [
        '#EXTM3U',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Audio",DEFAULT=YES,URI="r1/audio/index.m3u8"',
        '#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720',
        'r1/720p/index.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=2,RESOLUTION=1920x1080',
        'r1/1080p/index.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=854x480',
        'r1/480p/index.m3u8',
      ].join('\n'),
    );
    expect(video.audioUri).toBe('r1/audio/index.m3u8');
    expect(analysisRendition(video.renditions)?.uri).toBe('r1/720p/index.m3u8');
    expect(analysisRendition([{ uri: 'big', width: 3840, height: 2160 }])?.uri).toBe('big');
  });
});

describe('flags', () => {
  it('replaces the item’s own flags, keeps those from comparing items, and leaves dismissed ones off', () => {
    expect(mergeFlags(['blurry', 'duplicate'], ['dark', 'screenshot'], ['screenshot'])).toEqual(['dark', 'duplicate']);
    expect(mergeFlags(undefined, [])).toEqual([]);
  });

  it('keeps versions usable as summary keys', () => {
    expect(versionKey('yunet-16e0c0f1.sface-0ba9fbfa.r1')).toBe('yunet-16e0c0f1_sface-0ba9fbfa_r1');
  });
});
