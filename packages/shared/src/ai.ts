/**
 * What the analysis finds in a library's photos and videos: faces and the
 * people they belong to, tags, quality, duplicates, and the edits people make
 * to all of these. Shapes shared by the apps, the functions and the import.
 */
import type { DatePrecision, ItemKind } from './model.ts';

/**
 * The steps of the analysis. Pixel steps read the picture (or the video) and
 * run a model; each item remembers which version of each it has had, so a
 * step runs again only when its version changes. Everything else (tags,
 * flags, duplicates, date suggestions, people) is worked out from what these
 * stored, without reading any media.
 */
export const PIXEL_STEPS = ['faces', 'clip', 'quality', 'caption', 'transcript', 'moments', 'poster', 'chapters'] as const;
export type AnalysisStep = (typeof PIXEL_STEPS)[number];

/** Which steps apply to which kind of item. Live Photos are photos. */
export const STEPS_FOR: Record<ItemKind, readonly AnalysisStep[]> = {
  photo: ['faces', 'clip', 'quality', 'caption'],
  video: ['faces', 'clip', 'quality', 'caption', 'transcript', 'moments', 'poster', 'chapters'],
};

export interface StepRecord<TS = unknown> {
  /** The version of the step that ran: see `STEP_VERSIONS` in @replay/vision. */
  v: string;
  at: TS;
  /** Why it could not be done. Not retried until the version changes, unless asked. */
  error?: string;
}

export type ItemAnalysis<TS = unknown> = Partial<Record<AnalysisStep, StepRecord<TS>>>;

/** The steps an item still needs: never run, or run at another version, or failed when retrying failures. */
export function pendingSteps(
  kind: ItemKind,
  analysis: ItemAnalysis | null | undefined,
  versions: Readonly<Partial<Record<AnalysisStep, string>>>,
  options: { retryFailed?: boolean; only?: readonly AnalysisStep[] } = {},
): AnalysisStep[] {
  return STEPS_FOR[kind].filter((step) => {
    const version = versions[step];
    if (!version) return false;
    if (options.only && !options.only.includes(step)) return false;
    const done = analysis?.[step];
    if (!done || done.v !== version) return true;
    return Boolean(done.error) && options.retryFailed === true;
  });
}

/** Measures of a photo (or a video's poster) kept for cleanup. */
export interface QualityFacts {
  /** Variance of the Laplacian at 512 pixels on the long side. Under about 60 is blurred. */
  sharpness: number;
  brightness: number;
  contrast: number;
  dark: number;
  bright: number;
  /** 64-bit difference hash, 16 hex digits. */
  dhash: string;
}

/** Reasons an item might not be worth keeping, for the cleanup queues. */
export const ITEM_FLAGS = ['screenshot', 'document', 'receipt', 'blurry', 'dark', 'blank', 'accidental', 'duplicate', 'dateSuspect'] as const;
export type ItemFlag = (typeof ITEM_FLAGS)[number];

export const FLAG_LABELS: Record<ItemFlag, string> = {
  screenshot: 'Screenshots',
  document: 'Documents',
  receipt: 'Receipts',
  blurry: 'Blurry',
  dark: 'Too dark',
  blank: 'Blank',
  accidental: 'Accidental',
  duplicate: 'Duplicates',
  dateSuspect: 'Date looks wrong',
};

/** The junk flags, which a person can look through and delete or keep. */
export const JUNK_FLAGS: readonly ItemFlag[] = ['screenshot', 'document', 'receipt', 'blurry', 'dark', 'blank', 'accidental'];

/** A better date for an item, worked out from when the faces in it were seen elsewhere. */
export interface DateSuggestion {
  takenAt: string;
  datePrecision: DatePrecision;
  /** Words for the person deciding, such as "Faces match photos from 2006 to 2008". */
  reason: string;
  /** Earliest and latest year the faces were seen in. */
  from: number;
  to: number;
}

/** A chapter of a long video, as found by scene changes. */
export interface Chapter {
  startSec: number;
  /** Empty until someone names it. */
  title: string;
  /** A date read off the picture (a camcorder's stamp) or given by a person. */
  takenAt: string | null;
  datePrecision: DatePrecision;
  dateSource: 'stamp' | 'person' | null;
  event: string | null;
}

export const CHAPTERS_MAX = 100;
export const CHAPTER_TITLE_MAX_LENGTH = 80;

/** `libraries/{libraryId}/faces/{faceId}`. The ID is the item's ID, a dash, and a short counter. */
export interface FaceDoc<TS = unknown, TV = unknown> {
  itemId: string;
  kind: ItemKind;
  /** Left, top, width and height as fractions of the picture as displayed. */
  box: [number, number, number, number];
  /** Eyes, nose tip and mouth corners as x, y pairs in the same fractions. Empty for a face drawn around a head with no face to see. */
  landmarks: number[];
  /** Unit-length SFace embedding (a Firestore vector of 128). Null for a face with nothing to recognise. */
  embedding: TV | null;
  /** Detection confidence, 0 to 1. One for a face drawn by a person. */
  score: number;
  /** Laplacian variance of the aligned face. */
  sharpness: number;
  /** Width of the face in pixels on the 2048-pixel copy, or the video frame. */
  size: number;
  /** For a face in a video, the second it is best seen at, and every second it was seen at. */
  frameSec: number | null;
  seenAt: number[];
  /** The item's date, copied here so faces can be compared across years. */
  takenAt: string | null;
  year: number | null;
  personId: string | null;
  /** Whether a person (sticky) or the clustering (provisional) put this face with `personId`. */
  assignedBy: 'auto' | 'person' | null;
  assignedByUid: string | null;
  /** Distance to the person's faces when the clustering assigned it. */
  distance: number | null;
  /** People this face has been said not to be. */
  rejected: string[];
  /** For the vector search's pre-filter: true once the face belongs to someone. */
  assigned: boolean;
  /** True when good enough to found or grow a person: big, sharp, confidently a face, and looking towards the camera. */
  clusterable: boolean;
  source: 'detected' | 'drawn';
  /** Said not to be a face at all. Kept, so finding faces again does not bring it back. */
  ignored: boolean;
  updatedAt: TS;
}

/** `libraries/{libraryId}/people/{personId}`. A person with no name is a group of faces the clustering found. */
export interface PersonDoc<TS = unknown> {
  name: string;
  /** Other names to find them by: "Nana", "Grandma". */
  aliases: string[];
  /** Year of birth, when known. Lets dates be checked against how old they look. */
  born: number | null;
  relationship: string | null;
  /** The family member's account, for "this is me". */
  memberUid: string | null;
  coverFaceId: string | null;
  faceCount: number;
  itemCount: number;
  /** Strangers in the background, hidden from the people list. */
  hidden: boolean;
  /** Set when merged into another person. Kept so the merge can be undone. */
  mergedInto: string | null;
  createdBy: string | null;
  createdAt: TS;
  updatedAt: TS;
}

export interface PersonSummary {
  name: string;
  aliases?: string[];
  count: number;
  coverFaceId: string | null;
  hidden?: boolean;
  born?: number | null;
}

/** `libraries/{libraryId}/summary/people`: everyone in the library, for lists and search. */
export interface PeopleSummaryDoc {
  people: Record<string, PersonSummary>;
}

/** `libraries/{libraryId}/summary/tags`, keyed by `tagKey(name)`. */
export interface TagsSummaryDoc {
  tags: Record<string, { name: string; count: number }>;
  /** Tags a person has said never to suggest. */
  blocked?: string[];
}

/** `libraries/{libraryId}/summary/analysis`: how many items have had each version of each step. */
export interface AnalysisSummaryDoc {
  steps: Partial<Record<AnalysisStep, Record<string, number>>>;
  /** Items each step failed on, by version. */
  failed?: Partial<Record<AnalysisStep, Record<string, number>>>;
}

/**
 * `libraries/{libraryId}/embeddings/{itemId}`: the picture's SigLIP embedding
 * and the fields search narrows by. Never read by the apps; search reads it.
 */
export interface EmbeddingDoc<TV = unknown> {
  embedding: TV;
  kind: ItemKind;
  bucket: string;
  year: number | null;
  people: string[];
  tags: string[];
}

/** `libraries/{libraryId}/moments/{itemId}-{n}`: one stretch of a video, for "find the moment" search. */
export interface MomentDoc<TV = unknown> {
  itemId: string;
  startSec: number;
  endSec: number;
  embedding: TV;
  year: number | null;
}

/** `libraries/{libraryId}/transcripts/{itemId}`: what is said in a video. */
export interface TranscriptDoc<TS = unknown> {
  language: string | null;
  text: string;
  segments: Array<{ start: number; end: number; text: string }>;
  /** The different words said, from `transcriptWords`, to find the video by. */
  words?: string[];
  v: string;
  updatedAt: TS;
}

/** `libraries/{libraryId}/dupes/{groupId}`: items that are copies of one another, or a burst of one moment. */
export interface DupeGroupDoc<TS = unknown> {
  itemIds: string[];
  /** The one worth keeping, by sharpness, size and faces. */
  keeper: string;
  reason: 'copy' | 'burst';
  /** When the group was looked at and settled. */
  resolved: boolean;
  bucket: string;
  updatedAt: TS;
}

/**
 * What captioning one picture with Gemini costs, for the estimates shown
 * before turning captions on or running a backfill. Gemini 3 counts a
 * 1024-pixel picture as about 1,080 tokens and the prompt as about 460; the
 * answer is up to 160. Prices are Vertex global list prices for
 * gemini-3.5-flash-lite, per million tokens, and go stale.
 */
export const CAPTION_COST_USD = ((1080 + 460) * 0.3 + 160 * 2.5) / 1e6;

/** `libraries/{libraryId}/settings/ai` */
export interface AiSettingsDoc<TS = unknown> {
  /** Owner's choice to send pictures to Gemini for captions. Off unless turned on. */
  cloudCaptions: boolean;
  updatedBy?: string;
  updatedAt?: TS;
}

/** `libraries/{libraryId}/summary/peopleReview`: suggestions from the last clustering run. */
export interface PeopleReviewDoc {
  /** Pairs of people that look like one person and are never in a photo together. */
  merges: Array<{ a: string; b: string; distance: number }>;
  /** Faces that sit far from the rest of their person's. */
  outliers: Array<{ personId: string; faceId: string; distance: number }>;
  /** Faces have been found, or people changed, since the last run: the nightly run is due. */
  dirty?: boolean;
  /** Pairs someone said are two people, as `mergeKey(a, b)`. Never suggested again. */
  notSame?: string[];
  updatedAt?: unknown;
}

export const mergeKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** `libraries/{libraryId}/summary/cleanup`: what the review queues hold, as of the last review. */
export interface CleanupSummaryDoc {
  duplicates: number;
  dates: number;
  flags: Partial<Record<ItemFlag, number>>;
  /** Items have been analysed since the last review: the nightly review is due. */
  dirty?: boolean;
  updatedAt?: unknown;
}

export type EditAction =
  | 'nameFaces'
  | 'confirmFaces'
  | 'rejectFaces'
  | 'moveFaces'
  | 'ignoreFaces'
  | 'drawFace'
  | 'updatePerson'
  | 'mergePeople'
  | 'unmergePeople'
  | 'splitPerson'
  | 'hidePerson'
  | 'tagItems'
  | 'renameTag'
  | 'blockTag'
  | 'editItems'
  | 'editChapters'
  | 'acceptDate'
  | 'resolveCleanup';

/** `libraries/{libraryId}/edits/{editId}`: who changed what, with what it takes to undo it. */
export interface EditDoc<TS = unknown> {
  action: EditAction;
  by: string;
  at: TS;
  summary: string;
  /** Whatever the undo needs, such as the faces and where they were before. */
  undo: Record<string, unknown> | null;
  undone: boolean;
}

export const PERSON_NAME_MAX_LENGTH = 100;
export const TAG_MAX_LENGTH = 40;
export const ALIASES_MAX = 10;
export const PERSON_ID_PATTERN = /^[a-z0-9]{16}$/;
export const FACE_ID_PATTERN = /^[0-9a-f]{16}-[a-z0-9]{1,4}$/;
export const DUPE_GROUP_ID_PATTERN = /^[0-9a-f]{16}$/;

/** An item's year, when its date says which year it is. A decade is too loose to compare faces by. */
export function yearOfDate(date: { takenAt: string | null; datePrecision: DatePrecision }): number | null {
  if (!date.takenAt || date.datePrecision === 'unknown' || date.datePrecision === 'decade') return null;
  const year = Number(date.takenAt.slice(0, 4));
  return Number.isFinite(year) ? year : null;
}

/** The people in an item: everyone a face in it belongs to, once each. */
export function peopleOfFaces(faces: ReadonlyArray<Pick<FaceDoc, 'personId' | 'ignored'>>): string[] {
  return [...new Set(faces.filter((f) => f.personId && !f.ignored).map((f) => f.personId!))].sort();
}

export const faceIdOf = (itemId: string, n: number | string) => `${itemId}-${typeof n === 'number' ? n.toString(36) : n}`;
export const itemIdOfFace = (faceId: string) => faceId.slice(0, 16);

/** How a tag is stored and matched: lower case, single spaces. */
export const normalizeTag = (name: string) => name.replace(/\s+/g, ' ').trim().toLowerCase().slice(0, TAG_MAX_LENGTH);
/** Firestore map keys cannot hold every character a tag can, so tags are keyed by a cleaned form. */
export const tagKey = (name: string) => normalizeTag(name).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || '_';

export const UNNAMED = 'Unnamed person';
export const personLabel = (person: Pick<PersonSummary, 'name'> | null | undefined) => person?.name || UNNAMED;

export interface PersonEntry extends PersonSummary {
  id: string;
}

/** People to list: named ones by name, then unnamed groups biggest first. Hidden people only when asked for. */
export function listPeople(summary: PeopleSummaryDoc | null | undefined, options: { hidden?: boolean } = {}): PersonEntry[] {
  return Object.entries(summary?.people ?? {})
    .filter(([, person]) => typeof person?.count === 'number' && person.count > 0 && (options.hidden || !person.hidden))
    .map(([id, person]) => ({ id, ...person }))
    .sort((a, b) => {
      if (Boolean(a.name) !== Boolean(b.name)) return a.name ? -1 : 1;
      if (a.name && b.name) return a.name.localeCompare(b.name);
      return b.count - a.count;
    });
}

/** Named people whose name or an alias starts with, or contains, every word of the query. */
export function searchPeople(people: readonly PersonEntry[], query: string): PersonEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return people.filter((person) => {
    if (!person.name) return false;
    const names = [person.name, ...(person.aliases ?? [])].map((name) => name.toLowerCase());
    return words.every((word) => names.some((name) => name.includes(word)));
  });
}

export interface TagEntry {
  key: string;
  name: string;
  count: number;
}

export function listTags(summary: TagsSummaryDoc | null | undefined): TagEntry[] {
  return Object.entries(summary?.tags ?? {})
    .filter(([, tag]) => typeof tag?.name === 'string' && typeof tag.count === 'number' && tag.count > 0)
    .map(([key, tag]) => ({ key, name: tag.name, count: tag.count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export function searchTags(tags: readonly TagEntry[], query: string): TagEntry[] {
  const q = normalizeTag(query);
  if (!q) return [];
  return tags.filter((tag) => tag.name.includes(q) || q.includes(tag.name));
}

/** The tags an item shows: automatic ones that were not taken off, and ones added by hand. */
export function effectiveTags(auto: readonly string[], manual: readonly string[] = [], removed: readonly string[] = [], blocked: readonly string[] = []): string[] {
  const out = new Set<string>();
  for (const tag of auto) if (!removed.includes(tag) && !blocked.includes(tag)) out.add(tag);
  for (const tag of manual) out.add(tag);
  return [...out].sort();
}

/** "1990s", "2006", or "2006 to 2008", for when someone was seen. */
export function yearSpanLabel(from: number | null, to: number | null): string {
  if (from === null || to === null) return '';
  return from === to ? String(from) : `${from} to ${to}`;
}