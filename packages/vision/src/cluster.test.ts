import { describe, expect, it } from 'vitest';
import { clusterFaces, groupFaces, recognizeFace, type ClusterFace } from './cluster.ts';
import { normalize } from './sface.ts';

/** A repeatable stream of numbers, so the faces are the same every run. */
function random(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296 - 0.5;
  };
}

const rand = random(7);
const vector = () => normalize(Float32Array.from({ length: 128 }, rand));
/** A face of someone: their vector with a little of the moment's own. */
const near = (base: Float32Array, noise = 0.35) => normalize(base.map((v) => v + noise * rand() * 0.18));
const mix = (a: Float32Array, b: Float32Array, t: number) => normalize(a.map((v, i) => v * (1 - t) + b[i]! * t));

let counter = 0;
const face = (embedding: Float32Array, extra: Partial<ClusterFace> = {}): ClusterFace => ({
  id: `f${counter}`,
  itemId: `item${counter++}`,
  embedding,
  year: 2010,
  personId: null,
  human: false,
  rejected: [],
  clusterable: true,
  ...extra,
});

let ids = 0;
const newId = () => `new${ids++}`;

describe('grouping faces', () => {
  it('puts each person’s faces together', async () => {
    const [a, b] = [vector(), vector()];
    const faces = [...Array.from({ length: 10 }, () => face(near(a))), ...Array.from({ length: 10 }, () => face(near(b)))];
    const groups = (await groupFaces(faces)).map((g) => g.map((i) => faces[i]!.id).sort());
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.length).sort()).toEqual([10, 10]);
  });

  it('never puts two faces of one photo together', async () => {
    const a = vector();
    const faces = [face(near(a), { itemId: 'same' }), face(near(a), { itemId: 'same' })];
    expect(await groupFaces(faces)).toHaveLength(2);
  });
});

describe('people', () => {
  it('gives faces to the person named, and never to one they were said not to be', async () => {
    const [a, b] = [vector(), vector()];
    const named = [face(near(a), { personId: 'aiden', human: true }), face(near(a), { personId: 'aiden', human: true })];
    const rejected = face(near(a), { rejected: ['aiden'] });
    const others = Array.from({ length: 6 }, () => face(near(a)));
    const strangers = Array.from({ length: 4 }, () => face(near(b)));
    const result = await clusterFaces([...named, rejected, ...others, ...strangers], [{ id: 'aiden', named: true }], newId);
    for (const f of others) expect(result.assignments.get(f.id)?.personId).toBe('aiden');
    expect(result.assignments.get(rejected.id)?.personId).not.toBe('aiden');
    const strangerIds = new Set(strangers.map((f) => result.assignments.get(f.id)?.personId));
    expect(strangerIds.size).toBe(1);
    expect([...strangerIds][0]).toMatch(/^new/);
    expect(result.assignments.has(named[0]!.id)).toBe(false);
  });

  it('keeps an unnamed person’s ID from run to run', async () => {
    const a = vector();
    const faces = Array.from({ length: 5 }, () => face(near(a), { personId: 'p1' }));
    const result = await clusterFaces(faces, [{ id: 'p1', named: false }], newId);
    expect(new Set(faces.map((f) => result.assignments.get(f.id)?.personId))).toEqual(new Set(['p1']));
    expect(result.created).toEqual([]);
  });

  it('leaves a face seen once for a person to name', async () => {
    const result = await clusterFaces([face(vector())], [], newId);
    expect([...result.assignments.values()][0]?.personId).toBeNull();
  });

  it('walks a growing child back through the years', async () => {
    // Twenty years apart they look like two people; a year apart, like one.
    const [baby, adult] = [vector(), vector()];
    const at = (year: number) => mix(baby, adult, (year - 2000) / 20);
    const faces: ClusterFace[] = [];
    for (let year = 2000; year <= 2020; year++) {
      for (let n = 0; n < 4; n++) faces.push(face(near(at(year), 0.15), { year, human: year === 2020 && n < 2, personId: year === 2020 && n < 2 ? 'kid' : null }));
    }
    const farApart = 1 - faces[0]!.embedding.reduce((s, v, i) => s + v * faces[faces.length - 1]!.embedding[i]!, 0);
    expect(farApart).toBeGreaterThan(0.55);
    const result = await clusterFaces(faces, [{ id: 'kid', named: true }], newId);
    const baby2000 = faces.filter((f) => f.year === 2000).map((f) => result.assignments.get(f.id)?.personId);
    expect(baby2000).toEqual(['kid', 'kid', 'kid', 'kid']);
  });

  it('suggests joining two groups that look alike and are never together', async () => {
    const a = vector();
    const faces = [face(near(a, 0.1), { personId: 'x', human: true }), face(near(a, 0.1), { personId: 'y', human: true })];
    const result = await clusterFaces(faces, [{ id: 'x', named: true }, { id: 'y', named: true }], newId);
    expect(result.merges.map((m) => [m.a, m.b].sort())).toEqual([['x', 'y']]);
  });
});

describe('recognising a new face', () => {
  it('needs a clear winner well inside the threshold', () => {
    const face = { rejected: [], clusterable: true };
    expect(recognizeFace(face, [{ personId: 'a', distance: 0.2 }, { personId: 'b', distance: 0.4 }])).toEqual({ personId: 'a', distance: 0.2 });
    expect(recognizeFace(face, [{ personId: 'a', distance: 0.2 }, { personId: 'b', distance: 0.22 }])).toBeNull();
    expect(recognizeFace(face, [{ personId: 'a', distance: 0.5 }])).toBeNull();
    expect(recognizeFace({ rejected: ['a'], clusterable: true }, [{ personId: 'a', distance: 0.1 }])).toBeNull();
  });
});
