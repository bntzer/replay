/** Words too common to find anything by. */
const STOP_WORDS = new Set(
  (
    'the and for are but not you your yours all any can had her was one our out has him his how its may new now old see two way who did get got let ' +
    'say she too use that this with have from they will what when where which there their them then than been were into just like some very about ' +
    'would could should these those here also only over such yeah yes okay well going gonna wanna come came look said know think right really ' +
    'because there\'s it\'s that\'s don\'t i\'m you\'re we\'re what\'s'
  ).split(' '),
);
/** Firestore's `array-contains-any` takes at most this many. */
export const SPOKEN_QUERY_MAX_WORDS = 10;
/** A long tape says a lot; past this many different words the rest are dropped. */
export const TRANSCRIPT_WORDS_MAX = 3000;

/** Lower-case words with their punctuation and possessives taken off. */
export function spokenWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .split(/[^a-z0-9'\u00c0-\u024f]+/)
    .map((word) => word.replace(/^'+|'+$/g, '').replace(/'s$/, ''))
    .filter((word) => word.length >= 3 && !STOP_WORDS.has(word));
}

/** The different words a transcript says, for finding it by them. */
export function transcriptWords(text: string): string[] {
  return [...new Set(spokenWords(text))].slice(0, TRANSCRIPT_WORDS_MAX);
}

/** The words of a search worth looking for in what was said. */
export function spokenQuery(text: string): string[] {
  return [...new Set(spokenWords(text))].slice(0, SPOKEN_QUERY_MAX_WORDS);
}
