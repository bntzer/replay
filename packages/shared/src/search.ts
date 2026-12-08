import { normalizeTag, type PersonEntry, type TagEntry } from './ai.ts';
import type { ItemKind } from './model.ts';

/** What a search asks for, once the words that name something have been picked out. */
export interface SearchPlan {
  /** Everyone named, by person ID. A result has them all. */
  people: string[];
  /** Tags named, as stored. */
  tags: string[];
  kind: ItemKind | null;
  /** Inclusive. */
  years: { from: number; to: number } | null;
  /** 1 to 12, only ever alongside `years`. */
  month: number | null;
  /** The words left to match by what is in the picture, tags included. Empty when nothing is. */
  text: string;
}

export interface SearchVocabulary {
  people: readonly PersonEntry[];
  tags: readonly TagEntry[];
}

export const SEARCH_QUERY_MAX_LENGTH = 200;

const VIDEO_WORDS = new Set(['video', 'videos', 'movie', 'movies', 'clip', 'clips', 'tape', 'tapes', 'film', 'films']);
const PHOTO_WORDS = new Set(['photo', 'photos', 'picture', 'pictures', 'pic', 'pics', 'image', 'images', 'shot', 'shots']);
/** Words that join the parts of a query and say nothing about a picture by themselves. */
const JOINERS = new Set(['and', 'with', '&', '+', 'plus', 'or', 'of', 'from', 'in', 'on', 'at', 'during', 'the', 'a', 'an', 'all', 'some', 'me', 'show', 'find', 'by', 'to', 'between']);
/** Only these are trimmed from the ends of what is left, so "at the beach" keeps its "at the". */
const EDGE_JOINERS = new Set(['and', 'with', '&', '+', 'plus', 'or', 'of', 'from', 'show', 'me', 'find', 'all', 'some', 'by']);
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MAX_PHRASE_WORDS = 4;

const MIN_YEAR = 1850;
const MAX_YEAR = 2100;

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[“”"(),.!?;:]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

/** "erin's" is Erin. */
const bare = (word: string) => word.replace(/['’]s$/, '');

function monthOf(word: string): number | null {
  if (word.length < 3) return null;
  const index = MONTHS.findIndex((month) => month.startsWith(word));
  return index >= 0 ? index + 1 : null;
}

function yearOf(word: string): number | null {
  if (!/^\d{4}$/.test(word)) return null;
  const year = Number(word);
  return year >= MIN_YEAR && year <= MAX_YEAR ? year : null;
}

/** "1990s", "90s" or "'90s". */
function decadeOf(word: string): number | null {
  const full = /^(\d{3})0s$/.exec(word);
  if (full) {
    const year = Number(full[1]) * 10;
    return year >= MIN_YEAR && year <= MAX_YEAR ? year : null;
  }
  const short = /^['’]?(\d)0s$/.exec(word);
  if (short) {
    const tens = Number(short[1]) * 10;
    return tens >= 30 ? 1900 + tens : 2000 + tens;
  }
  return null;
}

type Match = { kind: 'person'; id: string } | { kind: 'tag'; tag: string };

/** Each phrase that names someone or a tag, to the first thing it names. People win over tags. */
function phrases(vocabulary: SearchVocabulary): Map<string, Match> {
  const table = new Map<string, Match>();
  const firstNames = new Map<string, string[]>();
  for (const person of vocabulary.people) {
    if (!person.name) continue;
    for (const name of [person.name, ...(person.aliases ?? [])]) {
      const phrase = words(name).join(' ');
      if (phrase && !table.has(phrase)) table.set(phrase, { kind: 'person', id: person.id });
    }
    const first = words(person.name)[0];
    if (first) firstNames.set(first, [...(firstNames.get(first) ?? []), person.id]);
  }
  // A first name alone is enough when only one person has it.
  for (const [first, ids] of firstNames) {
    if (ids.length === 1 && !table.has(first)) table.set(first, { kind: 'person', id: ids[0]! });
  }
  for (const tag of vocabulary.tags) {
    const phrase = words(tag.name).join(' ');
    if (phrase && !table.has(phrase)) table.set(phrase, { kind: 'tag', tag: normalizeTag(tag.name) });
  }
  return table;
}

/**
 * Reads a query the way a person means it. "Erin and Dad at the beach 2012"
 * is Erin and Dad, in 2012, and pictures that look like "at the beach".
 */
export function parseSearchQuery(query: string, vocabulary: SearchVocabulary): SearchPlan {
  const tokens = words(query.slice(0, SEARCH_QUERY_MAX_LENGTH));
  const table = phrases(vocabulary);
  const people: string[] = [];
  const tags: string[] = [];
  let kind: ItemKind | null = null;
  let years: SearchPlan['years'] = null;
  let month: number | null = null;
  // What each token turned out to be: kept for the picture search, or used up.
  const kept: boolean[] = tokens.map(() => true);
  // Tokens that are part of a name or a tag, so cannot also be a month.
  const claimed: boolean[] = tokens.map(() => false);
  const use = (from: number, count: number) => kept.fill(false, from, from + count);
  const addYears = (from: number, to: number) => {
    years = years ? { from: Math.min(years.from, from), to: Math.max(years.to, to) } : { from, to };
  };

  for (let i = 0; i < tokens.length; i++) {
    const word = tokens[i]!;

    let matched = false;
    for (let length = Math.min(MAX_PHRASE_WORDS, tokens.length - i); length >= 1 && !matched; length--) {
      const phrase = [...tokens.slice(i, i + length - 1), bare(tokens[i + length - 1]!)].join(' ');
      const match = table.get(phrase);
      if (!match) continue;
      matched = true;
      claimed.fill(true, i, i + length);
      if (match.kind === 'person') {
        if (!people.includes(match.id)) people.push(match.id);
        use(i, length);
      } else if (!tags.includes(match.tag)) {
        // Tags stay in the words, since what a picture looks like says more than whether it was tagged.
        tags.push(match.tag);
      }
      i += length - 1;
    }
    if (matched) continue;

    if (VIDEO_WORDS.has(word)) {
      kind = 'video';
      use(i, 1);
      continue;
    }
    if (PHOTO_WORDS.has(word)) {
      kind ??= 'photo';
      use(i, 1);
      continue;
    }

    const range = /^(\d{4})[-–](\d{2}|\d{4})$/.exec(word);
    if (range) {
      const from = yearOf(range[1]!);
      const to = yearOf(range[2]!.length === 2 ? range[1]!.slice(0, 2) + range[2]! : range[2]!);
      if (from !== null && to !== null && to >= from) {
        addYears(from, to);
        use(i, 1);
        continue;
      }
    }

    const decade = decadeOf(word);
    if (decade !== null) {
      addYears(decade, decade + 9);
      use(i, 1);
      continue;
    }

    const year = yearOf(word);
    if (year !== null) {
      // "2010 to 2012", "2010 through 2012", "2010 - 2012".
      const joiner = tokens[i + 1];
      const end = tokens[i + 2] ? yearOf(tokens[i + 2]!) : null;
      if (joiner && ['to', 'through', 'thru', 'until', '-', '–', 'and'].includes(joiner) && end !== null && end >= year) {
        addYears(year, end);
        use(i, 3);
        i += 2;
        continue;
      }
      addYears(year, year);
      use(i, 1);
      // A month counts only beside its year ("july 2012"), since "july" alone may be the fourth of it.
      const before = i > 0 && kept[i - 1] && !claimed[i - 1] ? monthOf(tokens[i - 1]!) : null;
      if (before !== null) {
        month = before;
        use(i - 1, 1);
      }
    }
  }

  // A month without exactly one year to go with it is too loose to narrow by.
  const plainYears = years as SearchPlan['years'];
  if (month !== null && (!plainYears || plainYears.from !== plainYears.to)) month = null;

  const left = tokens.filter((_, i) => kept[i]);
  while (left.length > 0 && EDGE_JOINERS.has(left[0]!)) left.shift();
  while (left.length > 0 && EDGE_JOINERS.has(left.at(-1)!)) left.pop();
  const text = left.every((word) => JOINERS.has(word)) ? '' : left.join(' ');

  return { people, tags, kind, years: plainYears, month, text };
}

/** Whether a plan asks for anything a picture search can answer. */
export const planNarrows = (plan: SearchPlan) => plan.text !== '' || plan.people.length > 0 || plan.tags.length > 0;
