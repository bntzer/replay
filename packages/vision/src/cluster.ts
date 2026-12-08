/**
 * Groups a library's faces into people. Ported from the Chatbooks Smart
 * Select clustering and Era Bridge, with what a shared library adds: faces a
 * person named are fixed, a face said not to be someone never goes back to
 * them, and the groups nobody has named yet keep their IDs from run to run.
 *
 * Pure apart from the matrix multiply it is given: faces in, assignments
 * out. Embeddings are unit length, so cosine distance is one minus the dot
 * product.
 */
import { jsDotProducts, type DotProducts } from './gemm.ts';

export const CLUSTER_TUNING = {
  /** Two faces closer than this may be the same person. SFace separates around 0.6 to 0.7; stricter here because a wrong merge is worse than a split. */
  distance: 0.55,
  /** A face joins a group only when the next-best group is at least this much farther; otherwise it starts its own and the merge pass decides. */
  ambiguityMargin: 0.05,
  /** Passes reassigning every face to its nearest settled group. */
  refinementPasses: 3,
  /** Groups closer than this become one, unless they are ever in the same photo. */
  mergeDistance: 0.4,
  /** Era Bridge: a face carried to the next year must be this fraction of `distance` from the person. */
  gateFactor: 0.8,
  /** Era Bridge: distinct photos that must agree before a year is joined on. */
  minItemsPerHop: 3,
  /** Era Bridge: the faces carried per year, to anchor the year after. */
  maxFacesPerHop: 10,
  /** Era Bridge: a year with nothing to go on is stepped over this many times before the walk stops. */
  maxGapYears: 1,
  /** An unnamed group needs faces in this many photos. One-offs are left for a person to name. */
  minItemsForPerson: 2,
  /** Small or soft faces join someone only when this close to them. */
  looseDistance: 0.45,
  /** People this close who are never in a photo together are suggested as one. */
  suggestMergeDistance: 0.5,
  /** A face this far from the rest of its person is worth a look. */
  outlierDistance: 0.6,
};
export type ClusterTuning = typeof CLUSTER_TUNING;

export interface ClusterFace {
  id: string;
  itemId: string;
  embedding: Float32Array;
  year: number | null;
  personId: string | null;
  /** Put with `personId` by a person: fixed, and evidence of who they are. */
  human: boolean;
  /** People this face has been said not to be. */
  rejected: readonly string[];
  clusterable: boolean;
}

export interface ClusterPerson {
  id: string;
  named: boolean;
}

export interface FaceAssignment {
  personId: string | null;
  distance: number | null;
}

export interface ClusterResult {
  /** For every face a person has not decided on. */
  assignments: Map<string, FaceAssignment>;
  /** IDs given to groups that are new this run. */
  created: string[];
  merges: Array<{ a: string; b: string; distance: number }>;
  outliers: Array<{ personId: string; faceId: string; distance: number }>;
}

export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
  const n = a.length;
  let i = 0;
  for (; i + 3 < n; i += 4) {
    s0 += a[i]! * b[i]!;
    s1 += a[i + 1]! * b[i + 1]!;
    s2 += a[i + 2]! * b[i + 2]!;
    s3 += a[i + 3]! * b[i + 3]!;
  }
  for (; i < n; i++) s0 += a[i]! * b[i]!;
  return s0 + s1 + s2 + s3;
}

function normalizeInto(target: Float32Array, sum: ArrayLike<number>) {
  const norm = Math.sqrt(dot(sum, sum));
  for (let i = 0; i < target.length; i++) target[i] = norm < 1e-12 ? 0 : sum[i]! / norm;
}

/** Vectors of one length kept end to end, as the matrix multiply wants them. */
class Rows {
  data: Float32Array;
  count = 0;
  constructor(readonly dim: number, capacity = 256) {
    this.data = new Float32Array(Math.max(1, capacity) * dim);
  }
  push(vector?: ArrayLike<number>): number {
    if ((this.count + 1) * this.dim > this.data.length) {
      const grown = new Float32Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    if (vector) this.data.set(vector, this.count * this.dim);
    return this.count++;
  }
  row(i: number): Float32Array {
    return this.data.subarray(i * this.dim, (i + 1) * this.dim);
  }
  get matrix(): Float32Array {
    return this.data.subarray(0, this.count * this.dim);
  }
}

const stack = (vectors: readonly ArrayLike<number>[], dim: number) => {
  const rows = new Rows(dim, vectors.length);
  for (const v of vectors) rows.push(v);
  return rows;
};

/** Faces handed to the multiply at a time while grouping. */
const CHUNK = 512;

/** Groups being built: running sums, their normalised centroids, and which photos and faces each holds. */
class Groups {
  readonly sums: Rows;
  readonly centroids: Rows;
  readonly items: Array<Set<string>> = [];
  readonly members: number[][] = [];
  readonly byItem = new Map<string, Set<number>>();

  constructor(readonly faces: readonly ClusterFace[], readonly dim: number) {
    this.sums = new Rows(dim);
    this.centroids = new Rows(dim);
  }

  get count() {
    return this.centroids.count;
  }

  /** A group with a centroid and nothing in it yet, as the refinement starts from. */
  seed(centroid: ArrayLike<number>): number {
    this.sums.push();
    this.items.push(new Set());
    this.members.push([]);
    return this.centroids.push(centroid);
  }

  join(face: number, g: number) {
    const { embedding, itemId } = this.faces[face]!;
    const sum = this.sums.row(g);
    for (let i = 0; i < this.dim; i++) sum[i]! += embedding[i]!;
    normalizeInto(this.centroids.row(g), sum);
    this.items[g]!.add(itemId);
    this.members[g]!.push(face);
    let set = this.byItem.get(itemId);
    if (!set) this.byItem.set(itemId, (set = new Set()));
    set.add(g);
  }

  found(face: number): number {
    const g = this.seed(this.faces[face]!.embedding);
    this.join(face, g);
    return g;
  }
}

/**
 * Chatbooks' pass over faces nobody has decided on: greedy assignment with an
 * ambiguity margin, reassignment to settled centroids, then merging groups
 * that are near-identical and never share a photo. Returns groups of indexes
 * into `faces`.
 */
export async function groupFaces(faces: readonly ClusterFace[], similarity: DotProducts = jsDotProducts, tuning: ClusterTuning = CLUSTER_TUNING): Promise<number[][]> {
  if (faces.length === 0) return [];
  const dim = faces[0]!.embedding.length;
  const order = faces.map((_, i) => i).sort((a, b) => (faces[a]!.year ?? 1e9) - (faces[b]!.year ?? 1e9) || faces[a]!.itemId.localeCompare(faces[b]!.itemId));
  const ordered = stack(order.map((i) => faces[i]!.embedding), dim);
  let groups = new Groups(faces, dim);

  // Greedy, a chunk at a time: groups untouched since the chunk began are judged by the multiply, the rest exactly.
  let touched = new Uint8Array(1024);
  for (let start = 0; start < order.length; start += CHUNK) {
    const rows = Math.min(CHUNK, order.length - start);
    const before = groups.count;
    const sim = before > 0 ? await similarity(ordered.data.subarray(start * dim, (start + rows) * dim), rows, groups.centroids.matrix, before, dim) : null;
    const changed: number[] = [];
    for (let r = 0; r < rows; r++) {
      const face = order[start + r]!;
      const { embedding, itemId } = faces[face]!;
      const blocked = groups.byItem.get(itemId);
      let best = -1;
      let bestDistance = Infinity;
      let runnerUp = Infinity;
      const consider = (g: number, d: number) => {
        if (d >= tuning.distance || d >= runnerUp || blocked?.has(g)) return;
        if (d < bestDistance) {
          runnerUp = bestDistance;
          bestDistance = d;
          best = g;
        } else runnerUp = d;
      };
      if (sim) {
        const offset = r * before;
        for (let g = 0; g < before; g++) {
          const d = 1 - sim[offset + g]!;
          if (d < tuning.distance && touched[g] !== 1) consider(g, d);
        }
      }
      for (const g of changed) consider(g, 1 - dot(embedding, groups.centroids.row(g)));
      const g = best >= 0 && runnerUp - bestDistance >= tuning.ambiguityMargin ? (groups.join(face, best), best) : groups.found(face);
      if (g >= touched.length) {
        const grown = new Uint8Array(touched.length * 2);
        grown.set(touched);
        touched = grown;
      }
      if (touched[g] !== 1) {
        touched[g] = 1;
        changed.push(g);
      }
    }
    for (const g of changed) touched[g] = 0;
  }

  for (let pass = 0; pass < tuning.refinementPasses; pass++) {
    const count = groups.count;
    const centroids = groups.centroids.matrix.slice();
    const ranked: Array<{ face: number; choices: Array<{ g: number; d: number }> }> = [];
    for (let start = 0; start < order.length; start += CHUNK) {
      const rows = Math.min(CHUNK, order.length - start);
      const sim = await similarity(ordered.data.subarray(start * dim, (start + rows) * dim), rows, centroids, count, dim);
      for (let r = 0; r < rows; r++) {
        const choices: Array<{ g: number; d: number }> = [];
        for (let g = 0; g < count; g++) {
          const d = 1 - sim[r * count + g]!;
          if (d < tuning.distance) choices.push({ g, d });
        }
        choices.sort((a, b) => a.d - b.d);
        ranked.push({ face: order[start + r]!, choices });
      }
    }
    // The surest faces claim their group first, so a photo's second face cannot take the place of a near-certain first.
    ranked.sort((a, b) => (a.choices[0]?.d ?? Infinity) - (b.choices[0]?.d ?? Infinity));
    const refined = new Groups(faces, dim);
    for (let g = 0; g < count; g++) refined.seed(centroids.subarray(g * dim, (g + 1) * dim));
    for (const { face, choices } of ranked) {
      const blocked = refined.byItem.get(faces[face]!.itemId);
      const choice = choices.find((c) => !blocked?.has(c.g));
      if (choice) refined.join(face, choice.g);
      else refined.found(face);
    }
    groups = new Groups(faces, dim);
    for (let g = 0; g < refined.count; g++) {
      if (refined.members[g]!.length === 0) continue;
      const kept = groups.seed(refined.centroids.row(g));
      for (const face of refined.members[g]!) groups.join(face, kept);
    }
  }

  return mergeGroups(groups, similarity, tuning.mergeDistance);
}

/** Closest pair first, recomputing only the merged group's row after each merge. */
async function mergeGroups(groups: Groups, similarity: DotProducts, mergeDistance: number): Promise<number[][]> {
  const count = groups.count;
  const dim = groups.dim;
  const alive = new Uint8Array(count).fill(1);
  if (mergeDistance > 0 && count > 1) {
    interface Pair { a: number; b: number; d: number; va: number; vb: number }
    const version = new Int32Array(count);
    const pairs: Pair[] = [];
    const centroids = groups.centroids.matrix;
    const block = 1024;
    for (let start = 0; start < count; start += block) {
      const rows = Math.min(block, count - start);
      const sim = await similarity(centroids.subarray(start * dim, (start + rows) * dim), rows, centroids, count, dim);
      for (let r = 0; r < rows; r++) {
        const a = start + r;
        for (let b = a + 1; b < count; b++) {
          const d = 1 - sim[r * count + b]!;
          if (d < mergeDistance) pairs.push({ a, b, d, va: 0, vb: 0 });
        }
      }
    }
    pairs.sort((x, y) => x.d - y.d);
    const disjoint = (x: Set<string>, y: Set<string>) => {
      const [small, large] = x.size < y.size ? [x, y] : [y, x];
      for (const item of small) if (large.has(item)) return false;
      return true;
    };
    for (let next = 0; next < pairs.length; next++) {
      const { a, b, va, vb } = pairs[next]!;
      if (!alive[a] || !alive[b] || version[a] !== va || version[b] !== vb) continue;
      if (!disjoint(groups.items[a]!, groups.items[b]!)) continue;
      const sum = groups.sums.row(a);
      const other = groups.sums.row(b);
      for (let i = 0; i < dim; i++) sum[i]! += other[i]!;
      normalizeInto(groups.centroids.row(a), sum);
      for (const item of groups.items[b]!) groups.items[a]!.add(item);
      groups.members[a]!.push(...groups.members[b]!);
      alive[b] = 0;
      version[a]! += 1;
      const row = await similarity(groups.centroids.row(a), 1, centroids, count, dim);
      for (let o = 0; o < count; o++) {
        if (!alive[o] || o === a) continue;
        const d = 1 - row[o]!;
        if (d >= mergeDistance) continue;
        const [lo, hi] = a < o ? [a, o] : [o, a];
        const fresh = { a: lo, b: hi, d, va: version[lo]!, vb: version[hi]! };
        let low = next + 1;
        let high = pairs.length;
        while (low < high) {
          const mid = (low + high) >> 1;
          if (pairs[mid]!.d < d) low = mid + 1;
          else high = mid;
        }
        pairs.splice(low, 0, fresh);
      }
    }
  }
  return groups.members.filter((_, g) => alive[g] === 1 && groups.members[g]!.length > 0);
}

/** What is known of one person: the faces that say who they are, and the faces said not to be them. */
interface Identity {
  exemplars: Float32Array[];
  years: Array<number | null>;
  /** Faces said not to be them, by index into the faces. */
  negatives: Array<{ face: number; embedding: Float32Array }>;
}

/** Every person's faces, end to end, with which person and which kind each column is. */
interface IdentityTable {
  ids: string[];
  matrix: Rows;
  person: Int32Array;
  /** The face a negative column came from, or -1 for a column that says who they are. */
  negativeFace: Int32Array;
}

function identityTable(identities: Map<string, Identity>, dim: number): IdentityTable {
  const ids = [...identities.keys()];
  const matrix = new Rows(dim);
  const person: number[] = [];
  const negativeFace: number[] = [];
  ids.forEach((id, p) => {
    const identity = identities.get(id)!;
    for (const e of identity.exemplars) {
      matrix.push(e);
      person.push(p);
      negativeFace.push(-1);
    }
    for (const n of identity.negatives) {
      matrix.push(n.embedding);
      person.push(p);
      negativeFace.push(n.face);
    }
  });
  return { ids, matrix, person: Int32Array.from(person), negativeFace: Int32Array.from(negativeFace) };
}

/**
 * For each query, the people it matches: within `threshold` of one of their
 * faces, and not nearer a face said not to be them. A group is not vetoed by
 * its own faces; the one rejected is left out of it afterwards instead.
 * Nearest first.
 */
async function matchIdentities(
  query: Float32Array,
  n: number,
  table: IdentityTable,
  similarity: DotProducts,
  threshold: number,
  own?: (row: number) => ReadonlySet<number> | undefined,
): Promise<Array<Array<{ personId: string; distance: number }>>> {
  const people = table.ids.length;
  const columns = table.matrix.count;
  const out: Array<Array<{ personId: string; distance: number }>> = [];
  if (people === 0 || columns === 0) return Array.from({ length: n }, () => []);
  const dim = table.matrix.dim;
  const positive = new Float32Array(people);
  const negative = new Float32Array(people);
  for (let start = 0; start < n; start += CHUNK) {
    const rows = Math.min(CHUNK, n - start);
    const sim = await similarity(query.subarray(start * dim, (start + rows) * dim), rows, table.matrix.matrix, columns, dim);
    for (let r = 0; r < rows; r++) {
      positive.fill(Infinity);
      negative.fill(Infinity);
      const mine = own?.(start + r);
      for (let c = 0; c < columns; c++) {
        const d = 1 - sim[r * columns + c]!;
        const p = table.person[c]!;
        const face = table.negativeFace[c]!;
        if (face < 0) {
          if (d < positive[p]!) positive[p] = d;
        } else if (!mine?.has(face) && d < negative[p]!) negative[p] = d;
      }
      const matches: Array<{ personId: string; distance: number }> = [];
      for (let p = 0; p < people; p++) {
        if (positive[p]! < threshold && negative[p]! > positive[p]!) matches.push({ personId: table.ids[p]!, distance: positive[p]! });
      }
      out.push(matches.sort((a, b) => a.distance - b.distance));
    }
  }
  return out;
}

/**
 * Era Bridge. Faces drift as a child grows, so a person known from one year
 * is walked a year at a time toward the rest of the library: each year's
 * faces that are well inside the gate, nearer this person than anyone else,
 * and agreed on by several photos become evidence for the year after.
 * Returns the faces carried, by index into `faces`.
 */
async function bridgeEras(
  faces: readonly ClusterFace[],
  candidates: readonly number[],
  identities: Map<string, Identity>,
  similarity: DotProducts,
  tuning: ClusterTuning,
): Promise<Map<number, { personId: string; distance: number }>> {
  const gate = tuning.distance * tuning.gateFactor;
  const carried = new Map<number, { personId: string; distance: number }>();
  const byYear = new Map<number, number[]>();
  for (const index of candidates) {
    const year = faces[index]!.year;
    if (year === null) continue;
    let list = byYear.get(year);
    if (!list) byYear.set(year, (list = []));
    list.push(index);
  }
  if (byYear.size === 0 || faces.length === 0) return carried;
  const dim = faces[0]!.embedding.length;
  const first = Math.min(...byYear.keys());
  const last = Math.max(...byYear.keys());

  for (const personId of [...identities.keys()]) {
    const identity = identities.get(personId)!;
    const known = identity.years.filter((y): y is number => y !== null);
    if (known.length === 0) continue;
    for (const step of [-1, 1]) {
      let year = step < 0 ? Math.min(...known) - 1 : Math.max(...known) + 1;
      let gaps = 0;
      while (year >= first && year <= last) {
        const open = (byYear.get(year) ?? []).filter((i) => !carried.has(i) && !faces[i]!.rejected.includes(personId));
        const bestPerItem = new Map<string, { index: number; distance: number }>();
        if (open.length > 0) {
          const table = identityTable(identities, dim);
          const query = stack(open.map((i) => faces[i]!.embedding), dim);
          const matches = await matchIdentities(query.matrix, open.length, table, similarity, tuning.distance);
          open.forEach((index, row) => {
            const mine = matches[row]!.find((m) => m.personId === personId);
            if (!mine || mine.distance >= gate) return;
            // Nearer anyone else, and it is theirs to take.
            if (matches[row]![0]!.personId !== personId) return;
            const current = bestPerItem.get(faces[index]!.itemId);
            if (!current || mine.distance < current.distance) bestPerItem.set(faces[index]!.itemId, { index, distance: mine.distance });
          });
        }
        if (bestPerItem.size < tuning.minItemsPerHop) {
          if (++gaps > tuning.maxGapYears) break;
          year += step;
          continue;
        }
        gaps = 0;
        const kept = [...bestPerItem.values()].sort((a, b) => a.distance - b.distance).slice(0, tuning.maxFacesPerHop);
        for (const { index, distance } of kept) {
          carried.set(index, { personId, distance });
          identity.exemplars.push(faces[index]!.embedding);
          identity.years.push(year);
        }
        year += step;
      }
    }
  }
  return carried;
}

const mean = (vectors: readonly ArrayLike<number>[], dim: number) => {
  const sum = new Float32Array(dim);
  for (const v of vectors) for (let i = 0; i < dim; i++) sum[i]! += v[i]!;
  const out = new Float32Array(dim);
  normalizeInto(out, sum);
  return out;
};

/**
 * Works out who every undecided face is. Faces a person decided on are
 * never moved; they are what the people are known by.
 */
export async function clusterFaces(
  faces: readonly ClusterFace[],
  people: readonly ClusterPerson[],
  newId: () => string,
  options: { similarity?: DotProducts; tuning?: ClusterTuning } = {},
): Promise<ClusterResult> {
  const similarity = options.similarity ?? jsDotProducts;
  const tuning = options.tuning ?? CLUSTER_TUNING;
  const empty: ClusterResult = { assignments: new Map(), created: [], merges: [], outliers: [] };
  if (faces.length === 0) return empty;
  const dim = faces[0]!.embedding.length;
  const named = new Set(people.filter((p) => p.named).map((p) => p.id));
  const known = new Set(people.map((p) => p.id));

  // Who each person is, from the faces people put with them.
  const identities = new Map<string, Identity>();
  faces.forEach((face) => {
    if (!face.human || !face.personId || !known.has(face.personId)) return;
    let identity = identities.get(face.personId);
    if (!identity) identities.set(face.personId, (identity = { exemplars: [], years: [], negatives: [] }));
    identity.exemplars.push(face.embedding);
    identity.years.push(face.year);
  });
  faces.forEach((face, index) => {
    for (const personId of face.rejected) identities.get(personId)?.negatives.push({ face: index, embedding: face.embedding });
  });

  const free = faces.map((_, i) => i).filter((i) => !faces[i]!.human);
  const strong = free.filter((i) => faces[i]!.clusterable);
  const weak = free.filter((i) => !faces[i]!.clusterable);
  const result = new Map<number, string | null>();

  const carried = await bridgeEras(faces, strong, identities, similarity, tuning);
  for (const [index, { personId }] of carried) result.set(index, personId);

  // Groups of the rest, each matched to someone known, or kept as an unnamed person.
  const groups = (await groupFaces(strong.map((i) => faces[i]!), similarity, tuning))
    .map((members) => members.map((m) => strong[m]!).filter((i) => !carried.has(i)))
    .filter((members) => members.length > 0);
  const centroids = stack(groups.map((members) => mean(members.map((i) => faces[i]!.embedding), dim)), dim);
  const owners = groups.map((members) => new Set(members));
  const matches = await matchIdentities(centroids.matrix, groups.length, identityTable(identities, dim), similarity, tuning.distance, (row) => owners[row]);

  const claimedUnnamed = new Set<string>();
  const created: string[] = [];
  groups.forEach((members, g) => {
    let personId: string | null = matches[g]![0]?.personId ?? null;
    if (!personId) {
      // Keep the ID most of these faces had before, so an unnamed person stays the same person.
      const before = new Map<string, number>();
      for (const i of members) {
        const previous = faces[i]!.personId;
        if (previous && known.has(previous)) before.set(previous, (before.get(previous) ?? 0) + 1);
      }
      const [previous, n] = [...before].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
      if (previous && n * 2 >= members.length && (named.has(previous) || !claimedUnnamed.has(previous))) {
        personId = previous;
        if (!named.has(previous)) claimedUnnamed.add(previous);
      } else if (new Set(members.map((i) => faces[i]!.itemId)).size >= tuning.minItemsForPerson) {
        personId = newId();
        created.push(personId);
        claimedUnnamed.add(personId);
      }
    }
    for (const i of members) result.set(i, personId !== null && faces[i]!.rejected.includes(personId) ? null : personId);
  });

  const personOf = (i: number) => (faces[i]!.human ? faces[i]!.personId : result.get(i) ?? null);
  const personCentroids = () => {
    const members = new Map<string, number[]>();
    faces.forEach((_, i) => {
      const personId = personOf(i);
      if (!personId) return;
      let list = members.get(personId);
      if (!list) members.set(personId, (list = []));
      list.push(i);
    });
    const ids = [...members.keys()];
    return { ids, members, matrix: stack(ids.map((id) => mean(members.get(id)!.map((i) => faces[i]!.embedding), dim)), dim) };
  };

  // Small or soft faces, only to someone they are clearly nearest.
  let everyone = personCentroids();
  if (weak.length > 0 && everyone.ids.length > 0) {
    const query = stack(weak.map((i) => faces[i]!.embedding), dim);
    const sim = await similarity(query.matrix, weak.length, everyone.matrix.matrix, everyone.ids.length, dim);
    weak.forEach((i, r) => {
      let best = -1;
      let bestDistance = Infinity;
      let runnerUp = Infinity;
      for (let p = 0; p < everyone.ids.length; p++) {
        if (faces[i]!.rejected.includes(everyone.ids[p]!)) continue;
        const d = 1 - sim[r * everyone.ids.length + p]!;
        if (d < bestDistance) {
          runnerUp = bestDistance;
          bestDistance = d;
          best = p;
        } else if (d < runnerUp) runnerUp = d;
      }
      const ok = best >= 0 && bestDistance < tuning.looseDistance && runnerUp - bestDistance >= tuning.ambiguityMargin;
      result.set(i, ok ? everyone.ids[best]! : null);
    });
    everyone = personCentroids();
  }

  // One face per person per photo: a person's own decision wins, then the nearer face.
  const centroidOf = (personId: string) => everyone.matrix.row(everyone.ids.indexOf(personId));
  const byItemPerson = new Map<string, number[]>();
  faces.forEach((face, i) => {
    const personId = personOf(i);
    if (!personId) return;
    const key = `${face.itemId}\u0000${personId}`;
    byItemPerson.set(key, [...(byItemPerson.get(key) ?? []), i]);
  });
  for (const [key, list] of byItemPerson) {
    if (list.length < 2) continue;
    const centroid = centroidOf(key.split('\u0000')[1]!);
    const keep = list.find((i) => faces[i]!.human) ?? list.reduce((a, b) => (dot(faces[a]!.embedding, centroid) >= dot(faces[b]!.embedding, centroid) ? a : b));
    for (const i of list) if (i !== keep && !faces[i]!.human) result.set(i, null);
  }
  everyone = personCentroids();
  const index = new Map(everyone.ids.map((id, p) => [id, p]));

  const assignments = new Map<string, FaceAssignment>();
  const outliers: ClusterResult['outliers'] = [];
  faces.forEach((face, i) => {
    const personId = personOf(i);
    const p = personId ? index.get(personId) : undefined;
    const distance = p === undefined ? null : Math.round((1 - dot(face.embedding, everyone.matrix.row(p))) * 1000) / 1000;
    if (!face.human) assignments.set(face.id, { personId: p === undefined ? null : personId, distance });
    if (personId && distance !== null && distance > tuning.outlierDistance) outliers.push({ personId, faceId: face.id, distance });
  });

  // People who look like one person and are never in a photo together.
  const merges: ClusterResult['merges'] = [];
  const count = everyone.ids.length;
  if (count > 1) {
    const itemsOf = everyone.ids.map((id) => new Set(everyone.members.get(id)!.map((i) => faces[i]!.itemId)));
    const sim = await similarity(everyone.matrix.matrix, count, everyone.matrix.matrix, count, dim);
    for (let a = 0; a < count; a++) {
      for (let b = a + 1; b < count; b++) {
        const d = 1 - sim[a * count + b]!;
        if (d >= tuning.suggestMergeDistance) continue;
        if ([...itemsOf[a]!].some((item) => itemsOf[b]!.has(item))) continue;
        merges.push({ a: everyone.ids[a]!, b: everyone.ids[b]!, distance: Math.round(d * 1000) / 1000 });
      }
    }
  }
  merges.sort((x, y) => x.distance - y.distance);
  outliers.sort((x, y) => y.distance - x.distance);
  return { assignments, created, merges: merges.slice(0, 100), outliers: outliers.slice(0, 200) };
}

/**
 * Who a newly found face is, from the nearest faces already placed. Strict:
 * well inside the threshold, clearly nearer one person than any other, and
 * never someone it was said not to be. Otherwise it waits for the next full run.
 */
export function recognizeFace(
  face: Pick<ClusterFace, 'rejected' | 'clusterable'>,
  neighbours: ReadonlyArray<{ personId: string; distance: number }>,
  tuning: ClusterTuning = CLUSTER_TUNING,
): FaceAssignment | null {
  const nearest = new Map<string, number>();
  for (const { personId, distance } of neighbours) {
    if (face.rejected.includes(personId)) continue;
    nearest.set(personId, Math.min(nearest.get(personId) ?? Infinity, distance));
  }
  const ranked = [...nearest].sort((a, b) => a[1] - b[1]);
  const [best, runnerUp] = ranked;
  if (!best) return null;
  const limit = (face.clusterable ? tuning.distance : tuning.looseDistance) * tuning.gateFactor;
  if (best[1] >= limit) return null;
  if (runnerUp && runnerUp[1] - best[1] < tuning.ambiguityMargin) return null;
  return { personId: best[0], distance: Math.round(best[1] * 1000) / 1000 };
}
