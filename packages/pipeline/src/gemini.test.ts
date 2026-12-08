import { describe, expect, it } from 'vitest';
import { CAPTION_COST_USD } from '@replay/shared';
import { geminiCaptioner, readCaption } from './gemini.ts';

const answer = (value: unknown, status = 200) =>
  new Response(JSON.stringify(status === 200 ? { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(value) }] } }] } : { error: 'busy' }), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const good = { caption: ' Two children  build a sandcastle on a beach. ', tags: ['Sandcastle', 'beach', 'bucket'], scene: 'Beach', containsText: false, junk: 'none', decade: 1990 };

describe('cloud captions', () => {
  it('keeps what fits and drops what does not', () => {
    expect(readCaption(JSON.stringify(good))).toEqual({ caption: 'Two children build a sandcastle on a beach.', tags: ['sandcastle', 'beach', 'bucket'], junk: null, decade: 1990 });
    expect(readCaption(JSON.stringify({ ...good, junk: 'screenshot', decade: 1987, tags: Array.from({ length: 30 }, (_, i) => `tag ${i}`) }))).toMatchObject({
      junk: 'screenshot',
      decade: null,
      tags: expect.any(Array),
    });
    expect(readCaption(JSON.stringify({ ...good, tags: Array.from({ length: 30 }, (_, i) => `tag ${i}`) })).tags).toHaveLength(12);
    expect(readCaption(JSON.stringify({ ...good, junk: 'nonsense' })).junk).toBeNull();
    expect(() => readCaption('not json')).toThrow('not JSON');
    expect(() => readCaption(JSON.stringify({ ...good, caption: '' }))).toThrow('empty');
  });

  it('sends the picture and the prompt to the project’s own Vertex endpoint, and nothing about anyone in it', async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const captioner = geminiCaptioner({
      project: 'replay-family',
      accessToken: async () => 'token-1',
      fetch: (async (url: string, init: RequestInit) => {
        requests.push({ url, init });
        return answer(good);
      }) as typeof fetch,
    });
    expect(captioner.version).toBe('gemini-3.5-flash-lite.r1');
    const result = await captioner.caption(Buffer.from('jpeg bytes'), { kind: 'video' });
    expect(result.caption).toBe('Two children build a sandcastle on a beach.');

    const [{ url, init }] = requests as [{ url: string; init: RequestInit }];
    expect(url).toBe('https://aiplatform.googleapis.com/v1/projects/replay-family/locations/global/publishers/google/models/gemini-3.5-flash-lite:generateContent');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer token-1');
    const body = JSON.parse(init.body as string);
    const parts = body.contents[0].parts;
    expect(parts).toHaveLength(2);
    expect(parts[0].inlineData).toEqual({ mimeType: 'image/jpeg', data: Buffer.from('jpeg bytes').toString('base64') });
    expect(parts[1].text).toContain('Never name, identify, or guess who anyone is');
    expect(parts[1].text).toContain('frame from a home video');
    expect(body.generationConfig.responseSchema.required).toContain('decade');
    expect(body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'MINIMAL' });
  });

  it('turns thinking off the way each model generation accepts', async () => {
    const bodies: Array<{ generationConfig: { thinkingConfig: unknown } }> = [];
    const send = (async (_url: string, init: RequestInit) => (bodies.push(JSON.parse(init.body as string)), answer(good))) as typeof fetch;
    await geminiCaptioner({ project: 'p', model: 'gemini-2.5-flash', accessToken: async () => 't', fetch: send }).caption(Buffer.from('x'), { kind: 'photo' });
    expect(bodies[0]!.generationConfig.thinkingConfig).toEqual({ thinkingBudget: 0 });
  });

  it('waits and tries again when Vertex is busy, and gives up at once when the request is wrong', async () => {
    let calls = 0;
    const flaky = geminiCaptioner({
      project: 'p',
      location: 'global',
      accessToken: async () => 't',
      fetch: (async (url: string) => {
        expect(url.startsWith('https://aiplatform.googleapis.com/')).toBe(true);
        return ++calls === 1 ? answer(null, 429) : answer(good);
      }) as typeof fetch,
    });
    await expect(flaky.caption(Buffer.from('x'), { kind: 'photo' })).resolves.toMatchObject({ decade: 1990 });
    expect(calls).toBe(2);

    calls = 0;
    const wrong = geminiCaptioner({ project: 'p', accessToken: async () => 't', fetch: (async () => (calls++, answer(null, 400))) as unknown as typeof fetch });
    await expect(wrong.caption(Buffer.from('x'), { kind: 'photo' })).rejects.toThrow('Gemini said 400');
    expect(calls).toBe(1);
  }, 15_000);

  it('costs a fraction of a cent a picture', () => {
    expect(CAPTION_COST_USD).toBeGreaterThan(0.0003);
    expect(CAPTION_COST_USD).toBeLessThan(0.001);
  });
});
