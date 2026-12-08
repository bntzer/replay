import { describe, expect, it } from 'vitest';
import { SPOKEN_QUERY_MAX_WORDS, spokenQuery, transcriptWords } from './words.ts';

describe('spoken words', () => {
  it('keeps the words worth finding a video by, once each', () => {
    expect(transcriptWords('Happy birthday, dear Erin! Erin’s cake… and the candles, the CANDLES.')).toEqual(['happy', 'birthday', 'dear', 'erin', 'cake', 'candles']);
  });

  it('reads a search the same way, up to what one query can ask for', () => {
    expect(spokenQuery('blow out the candles')).toEqual(['blow', 'candles']);
    expect(spokenQuery(Array.from({ length: 20 }, (_, i) => `word${i}`).join(' '))).toHaveLength(SPOKEN_QUERY_MAX_WORDS);
  });
});
