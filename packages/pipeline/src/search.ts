import type { Firestore, Query } from 'firebase-admin/firestore';
import { paths, spokenQuery, spokenWords, transcriptWords, yearOfDate, type DatePrecision, type ItemKind, type SearchPlan, type TranscriptDoc } from '@replay/shared';
import { Writes } from './bulk.ts';

export interface SearchHit {
  itemId: string;
  /** How well the picture matches the words, as a cosine. Null when nothing was matched by picture. */
  score: number | null;
}

/** A place in a video that answers a search, by how it looks there or by what is said. */
export interface MomentHit {
  itemId: string;
  sec: number;
  source: 'picture' | 'speech';
  /** What is said there, for a match by speech. */
  text: string | null;
}

export interface SearchOutcome {
  hits: SearchHit[];
  /** "picture" ranked by what is in the pictures; "people" and "tags" listed newest first. */
  method: 'picture' | 'people' | 'tags' | 'none';
  /** At most one per video: what is said first, then how it looks. */
  moments: MomentHit[];
}

export const SEARCH_RESULTS_MAX = 200;
/**
 * Firestore's largest nearest-neighbour answer. Asked for whenever results
 * are then narrowed here, so that enough are left.
 */
const NEAREST_WIDE = 1000;
const NEAREST_NARROW = 400;
/**
 * SigLIP cosines between words and pictures are small: a good match is about
 * 0.1, an unrelated picture about 0. Results end well short of the best one,
 * or at the floor, whichever comes first.
 */
const SCORE_WINDOW = 0.06;
const SCORE_FLOOR = 0.045;
/** A tag the query names lifts a picture a little: a tag is a second opinion from the same model. */
const TAG_BONUS = 0.01;
export const MOMENT_RESULTS_MAX = 24;
const NEAREST_MOMENTS = 200;
/** Transcripts read to find where the words are said. Each can be long. */
const TRANSCRIPTS_READ = 60;
const SNIPPET_LENGTH = 160;

interface Facts {
  kind: ItemKind;
  bucket: string;
  year: number | null;
  people: readonly string[];
  tags: readonly string[];
}

function matches(facts: Facts, plan: SearchPlan): boolean {
  if (plan.kind && facts.kind !== plan.kind) return false;
  if (!plan.people.every((id) => facts.people.includes(id))) return false;
  if (plan.years) {
    const decade = /^(\d{3}0)s$/.exec(facts.bucket);
    if (decade) {
      // Dated only to its decade: in when the decade overlaps.
      const start = Number(decade[1]);
      if (start + 9 < plan.years.from || start > plan.years.to) return false;
    } else if (facts.year === null || facts.year < plan.years.from || facts.year > plan.years.to) {
      return false;
    }
    if (plan.month !== null && facts.bucket !== `${plan.years.from}-${String(plan.month).padStart(2, '0')}`) return false;
  }
  return true;
}

/**
 * Items that answer a search. Words go through `embedText` to the nearest
 * pictures; without words, or when pictures cannot be searched, the people
 * and tags it names are listed instead.
 */
export async function searchItems(
  db: Firestore,
  libraryId: string,
  plan: SearchPlan,
  embedText: ((text: string) => Promise<Float32Array>) | null,
  log?: (line: string) => void,
): Promise<SearchOutcome> {
  let vector: Float32Array | null = null;
  if (plan.text && embedText) {
    try {
      vector = await embedText(plan.text);
    } catch (error) {
      log?.(`search: the words could not be read, listing instead: ${(error as Error).message}`);
    }
  }
  const moments = findMoments(db, libraryId, plan, vector).catch((error: Error) => {
    log?.(`search: moments in videos failed: ${error.message}`);
    return [];
  });
  if (vector) {
    try {
      return { hits: await byPicture(db, libraryId, plan, vector), method: 'picture', moments: await moments };
    } catch (error) {
      log?.(`search: picture search failed, listing instead: ${(error as Error).message}`);
    }
  }
  if (plan.people.length > 0) return { hits: await listed(db, libraryId, plan, 'people', plan.people[0]!), method: 'people', moments: await moments };
  if (plan.tags.length > 0) return { hits: await listed(db, libraryId, plan, 'tags', plan.tags[0]!), method: 'tags', moments: await moments };
  return { hits: [], method: 'none', moments: await moments };
}

async function findMoments(db: Firestore, libraryId: string, plan: SearchPlan, vector: Float32Array | null): Promise<MomentHit[]> {
  if (plan.kind === 'photo') return [];
  const [bySpeech, byLook] = await Promise.all([momentsBySpeech(db, libraryId, plan), vector ? momentsByPicture(db, libraryId, vector) : []]);
  const best = new Map<string, MomentHit>();
  for (const hit of [...bySpeech, ...byLook]) if (!best.has(hit.itemId)) best.set(hit.itemId, hit);
  if (best.size === 0) return [];
  // Moments know nothing of people or dates; their videos do.
  const refs = [...best.keys()].map((id) => db.doc(paths.embedding(libraryId, id)));
  const snapshots = await db.getAll(...refs, { fieldMask: ['kind', 'bucket', 'year', 'people'] });
  const kept = new Set(
    snapshots
      .filter((doc) => doc.exists && matches({ ...(doc.data() as Facts), people: (doc.data() as Facts).people ?? [], tags: [] }, plan))
      .map((doc) => doc.id),
  );
  return [...best.values()].filter((hit) => kept.has(hit.itemId)).slice(0, MOMENT_RESULTS_MAX);
}

async function momentsByPicture(db: Firestore, libraryId: string, vector: Float32Array): Promise<MomentHit[]> {
  const snapshot = await db
    .collection(paths.moments(libraryId))
    .select('itemId', 'startSec', '_distance')
    .findNearest({
      vectorField: 'embedding',
      queryVector: Array.from(vector),
      limit: NEAREST_MOMENTS,
      distanceMeasure: 'COSINE',
      distanceResultField: '_distance',
    })
    .get();
  const scored = snapshot.docs.map((doc) => {
    const data = doc.data() as { itemId: string; startSec: number; _distance: number };
    return { itemId: data.itemId, sec: data.startSec, score: 1 - data._distance };
  });
  if (scored.length === 0) return [];
  const cut = Math.max(SCORE_FLOOR, Math.max(...scored.map((hit) => hit.score)) - SCORE_WINDOW);
  return scored
    .filter((hit) => hit.score >= cut)
    .sort((a, b) => b.score - a.score)
    .map(({ itemId, sec }) => ({ itemId, sec, source: 'picture', text: null }));
}

/** Videos where the words are said, at the line that says most of them. */
async function momentsBySpeech(db: Firestore, libraryId: string, plan: SearchPlan): Promise<MomentHit[]> {
  const phrase = [plan.text, ...plan.tags].join(' ');
  const wanted = spokenQuery(phrase);
  if (wanted.length === 0) return [];
  const snapshot = await db
    .collection(paths.transcripts(libraryId))
    .where('words', 'array-contains-any', wanted)
    .select('words', 'segments')
    .limit(TRANSCRIPTS_READ)
    .get();
  // Two words or fewer must all be said; more, most of them.
  const needed = wanted.length <= 2 ? wanted.length : Math.ceil(wanted.length * 0.6);
  const spoken = phrase.toLowerCase().trim();
  const found: Array<MomentHit & { score: number }> = [];
  for (const doc of snapshot.docs) {
    const data = doc.data() as Pick<TranscriptDoc, 'words' | 'segments'>;
    const said = new Set(data.words ?? []);
    const matched = wanted.filter((word) => said.has(word)).length;
    if (matched < needed) continue;
    let line: TranscriptDoc['segments'][number] | null = null;
    let lineScore = -1;
    for (const segment of data.segments ?? []) {
      const words = new Set(spokenWords(segment.text));
      const score = wanted.filter((word) => words.has(word)).length + (segment.text.toLowerCase().includes(spoken) ? wanted.length : 0);
      if (score > lineScore) {
        line = segment;
        lineScore = score;
      }
    }
    if (!line) continue;
    const text = line.text.length > SNIPPET_LENGTH ? `${line.text.slice(0, SNIPPET_LENGTH - 1)}…` : line.text;
    found.push({ itemId: doc.id, sec: line.start, source: 'speech', text, score: matched + lineScore });
  }
  return found.sort((a, b) => b.score - a.score).map(({ score: _score, ...hit }) => hit);
}

async function byPicture(db: Firestore, libraryId: string, plan: SearchPlan, vector: Float32Array): Promise<SearchHit[]> {
  let query: Query = db.collection(paths.embeddings(libraryId));
  // One filter runs in the index; the rest are checked here.
  if (plan.people[0]) query = query.where('people', 'array-contains', plan.people[0]);
  else if (plan.kind) query = query.where('kind', '==', plan.kind);
  const narrowedHere = plan.people.length > 1 || (plan.people.length > 0 && plan.kind !== null) || plan.years !== null;
  const snapshot = await query
    // A projection must name the distance, or it is left out.
    .select('kind', 'bucket', 'year', 'people', 'tags', '_distance')
    .findNearest({
      vectorField: 'embedding',
      queryVector: Array.from(vector),
      limit: narrowedHere ? NEAREST_WIDE : NEAREST_NARROW,
      distanceMeasure: 'COSINE',
      distanceResultField: '_distance',
    })
    .get();

  const scored: SearchHit[] = [];
  for (const doc of snapshot.docs) {
    const data = doc.data() as Facts & { _distance: number };
    if (!matches(data, plan)) continue;
    const cosine = 1 - data._distance;
    const bonus = plan.tags.filter((tag) => data.tags?.includes(tag)).length * TAG_BONUS;
    scored.push({ itemId: doc.id, score: cosine + bonus });
  }
  if (scored.length === 0) return [];
  const best = Math.max(...scored.map((hit) => hit.score!));
  const cut = Math.max(SCORE_FLOOR, best - SCORE_WINDOW);
  return scored
    .filter((hit) => hit.score! >= cut)
    .sort((a, b) => b.score! - a.score!)
    .slice(0, SEARCH_RESULTS_MAX);
}

async function listed(db: Firestore, libraryId: string, plan: SearchPlan, field: 'people' | 'tags', value: string): Promise<SearchHit[]> {
  const snapshot = await db
    .collection(paths.items(libraryId))
    .where(field, 'array-contains', value)
    .orderBy('takenAt', 'desc')
    .select('kind', 'bucket', 'takenAt', 'datePrecision', 'people', 'tags')
    .limit(NEAREST_WIDE)
    .get();
  const hits: SearchHit[] = [];
  for (const doc of snapshot.docs) {
    const data = doc.data() as { kind: ItemKind; bucket: string; takenAt: string | null; datePrecision: DatePrecision; people?: string[]; tags?: string[] };
    const facts: Facts = { kind: data.kind, bucket: data.bucket, year: yearOfDate(data), people: data.people ?? [], tags: data.tags ?? [] };
    if (!plan.tags.every((tag) => facts.tags.includes(tag)) || !matches(facts, plan)) continue;
    hits.push({ itemId: doc.id, score: null });
    if (hits.length === SEARCH_RESULTS_MAX) break;
  }
  return hits;
}

/** Gives transcripts saved before they were searchable the words to find them by. Returns how many. */
export async function indexTranscripts(db: Firestore, libraryId: string): Promise<number> {
  const snapshot = await db.collection(paths.transcripts(libraryId)).select('text', 'words').get();
  const writes = new Writes(db);
  let changed = 0;
  for (const doc of snapshot.docs) {
    const data = doc.data() as Pick<TranscriptDoc, 'text' | 'words'>;
    if (data.words) continue;
    writes.update(doc.ref, { words: transcriptWords(data.text ?? '') });
    changed += 1;
  }
  await writes.close();
  return changed;
}
