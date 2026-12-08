import { describe, expect, it } from 'vitest';
import type { PersonEntry, TagEntry } from './ai.ts';
import { parseSearchQuery, planNarrows } from './search.ts';

const person = (id: string, name: string, aliases?: string[]): PersonEntry => ({ id, name, aliases, count: 10, coverFaceId: null });
const tag = (name: string): TagEntry => ({ key: name.replace(/ /g, '_'), name, count: 5 });

const vocabulary = {
  people: [
    person('erin000000000000', 'Erin Smith'),
    person('dad0000000000000', 'Steve Smith', ['Dad']),
    person('grandma000000000', 'Joan Smith', ['Grandma', 'Nana']),
    person('jo10000000000000', 'Jo Bloggs'),
    person('jo20000000000000', 'Jo Blythe'),
    person('unnamed000000000', ''),
  ],
  tags: [tag('beach'), tag('fourth of july'), tag('birthday'), tag('candles'), tag('christmas')],
};

const parse = (query: string) => parseSearchQuery(query, vocabulary);

describe('parseSearchQuery', () => {
  it('picks out people, a year and what is left to look for', () => {
    expect(parse('Erin and Dad at the beach 2012')).toEqual({
      people: ['erin000000000000', 'dad0000000000000'],
      tags: ['beach'],
      kind: null,
      years: { from: 2012, to: 2012 },
      month: null,
      text: 'at the beach',
    });
  });

  it('knows people by full name, alias, possessive, and a first name only they have', () => {
    expect(parse("grandma's birthday").people).toEqual(['grandma000000000']);
    expect(parse('nana').people).toEqual(['grandma000000000']);
    expect(parse('joan smith').people).toEqual(['grandma000000000']);
    expect(parse('erin').people).toEqual(['erin000000000000']);
    // Two people called Jo: a first name is not enough.
    expect(parse('jo').people).toEqual([]);
    expect(parse('jo blythe').people).toEqual(['jo20000000000000']);
  });

  it('leaves nothing to look for when the query only names people and dates', () => {
    const plan = parse('Erin with Dad in the 1990s');
    expect(plan.text).toBe('');
    expect(plan.years).toEqual({ from: 1990, to: 1999 });
    expect(planNarrows(plan)).toBe(true);
    expect(planNarrows(parse('2012'))).toBe(false);
  });

  it('reads year ranges, decades and a month beside its year', () => {
    expect(parse('2010-2012').years).toEqual({ from: 2010, to: 2012 });
    expect(parse('2010-12').years).toEqual({ from: 2010, to: 2012 });
    expect(parse('2006 to 2008').years).toEqual({ from: 2006, to: 2008 });
    expect(parse("'90s").years).toEqual({ from: 1990, to: 1999 });
    expect(parse('80s').years).toEqual({ from: 1980, to: 1989 });
    expect(parse('july 2009')).toMatchObject({ years: { from: 2009, to: 2009 }, month: 7, text: '' });
    expect(parse('dec 2009').month).toBe(12);
    // A month alone is not a date: it may be part of what is in the picture.
    expect(parse('july')).toMatchObject({ month: null, years: null, text: 'july' });
  });

  it('matches the longest tag first, so the fourth of july is not a month', () => {
    expect(parse('fourth of july 2010')).toMatchObject({ tags: ['fourth of july'], month: null, years: { from: 2010, to: 2010 }, text: 'fourth of july' });
  });

  it('reads videos and photos as the kind', () => {
    expect(parse('christmas videos')).toMatchObject({ kind: 'video', tags: ['christmas'], text: 'christmas' });
    expect(parse('photos of erin')).toMatchObject({ kind: 'photo', people: ['erin000000000000'], text: '' });
  });

  it('keeps words that name nothing for the picture search', () => {
    expect(parse('Erin blowing out candles')).toMatchObject({ people: ['erin000000000000'], tags: ['candles'], text: 'blowing out candles' });
    expect(parse('a red bicycle')).toMatchObject({ people: [], tags: [], text: 'a red bicycle' });
  });
});
