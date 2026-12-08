import { describe, expect, it } from 'vitest';
import { effectiveTags, listPeople, pendingSteps, searchPeople, tagKey, type PeopleSummaryDoc } from './ai.ts';

describe('which analysis steps an item still needs', () => {
  const versions = { faces: 'f2', clip: 'c1', quality: 'q1', transcript: 't1' };

  it('runs every step a new item has a version for', () => {
    expect(pendingSteps('photo', undefined, versions)).toEqual(['faces', 'clip', 'quality']);
    expect(pendingSteps('video', undefined, versions)).toEqual(['faces', 'clip', 'quality', 'transcript']);
  });

  it('runs only steps whose version changed', () => {
    const analysis = { faces: { v: 'f1', at: 0 }, clip: { v: 'c1', at: 0 }, quality: { v: 'q1', at: 0 } };
    expect(pendingSteps('photo', analysis, versions)).toEqual(['faces']);
  });

  it('leaves failures alone unless asked to retry them', () => {
    const analysis = { faces: { v: 'f2', at: 0, error: 'unreadable' }, clip: { v: 'c1', at: 0 }, quality: { v: 'q1', at: 0 } };
    expect(pendingSteps('photo', analysis, versions)).toEqual([]);
    expect(pendingSteps('photo', analysis, versions, { retryFailed: true })).toEqual(['faces']);
  });

  it('can be limited to some steps', () => {
    expect(pendingSteps('photo', undefined, versions, { only: ['clip'] })).toEqual(['clip']);
  });
});

describe('people', () => {
  const summary: PeopleSummaryDoc = {
    people: {
      a: { name: 'Erin', count: 3, coverFaceId: null },
      b: { name: '', count: 40, coverFaceId: null },
      c: { name: 'Dad', aliases: ['Steve'], count: 9, coverFaceId: null },
      d: { name: '', count: 2, coverFaceId: null },
      e: { name: 'Stranger', count: 1, coverFaceId: null, hidden: true },
    },
  };

  it('lists named people by name, then unnamed groups biggest first', () => {
    expect(listPeople(summary).map((p) => p.id)).toEqual(['c', 'a', 'b', 'd']);
    expect(listPeople(summary, { hidden: true }).map((p) => p.id)).toContain('e');
  });

  it('finds people by name or alias', () => {
    const people = listPeople(summary);
    expect(searchPeople(people, 'steve').map((p) => p.id)).toEqual(['c']);
    expect(searchPeople(people, 'er').map((p) => p.id)).toEqual(['a']);
  });
});

describe('tags', () => {
  it('keys tags by a cleaned form', () => {
    expect(tagKey('  Birthday Cake ')).toBe('birthday_cake');
    expect(tagKey('4th of July!')).toBe('4th_of_july');
  });

  it('shows automatic tags less the removed and blocked, plus manual ones', () => {
    expect(effectiveTags(['beach', 'dog', 'snow'], ['grandpa'], ['dog'], ['snow'])).toEqual(['beach', 'grandpa']);
  });
});
