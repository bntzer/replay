import { setTimeout as sleep } from 'node:timers/promises';
import { applicationDefault } from 'firebase-admin/app';
import { normalizeTag, type ItemDoc } from '@replay/shared';
import { STEP_VERSIONS } from '@replay/vision';
import type { CaptionResult, Captioner } from './analysis.ts';

export const DEFAULT_CAPTION_MODEL = 'gemini-3.5-flash-lite';
/** Where Vertex serves the default model. Gemini 3 models are only served from the global endpoint. */
export const DEFAULT_CAPTION_LOCATION = 'global';
/** The long side of the copy sent. Gemini sees no more detail than this anyway. */
export const CAPTION_LONG_SIDE = 1024;

const JUNK_CLASSES = ['none', 'screenshot', 'document', 'receipt', 'accidental'] as const;
const MAX_TAGS = 12;
const MAX_CAPTION_LENGTH = 500;

/*
 * The prompt and schema are what the caption step stores, so changing either
 * means bumping the caption revision in STEP_VERSIONS.
 *
 * Nothing about who is in the picture is ever sent: no names, no face
 * matches, no file metadata. The picture is re-encoded from pixels, so no
 * EXIF or location goes with it.
 */
const PROMPT = `This picture is from a private family photo archive. Describe it so the family can find it again by searching.

- caption: one or two plain sentences saying what is happening and where. Describe people only in general terms ("a girl in a red coat", "an older man"). Never name, identify, or guess who anyone is, even if they look famous.
- tags: up to ${MAX_TAGS} short lowercase words or phrases for what is in it: objects, animals, places, occasions, activities, weather. No people's names, no ages, no feelings.
- scene: one or two words for the setting, such as "beach", "kitchen", "birthday party".
- containsText: whether readable text is a main part of the picture.
- junk: "screenshot" for a capture of a screen, "document" for a page, form or whiteboard, "receipt" for a receipt, "accidental" for a pocket shot, floor or finger over the lens; otherwise "none".
- decade: the decade it was most likely taken in, as its first year (1970, 1980, ...), judged only from the picture itself: film, colours, print style, clothes, cars. null if there is nothing to go on.`;

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    caption: { type: 'STRING' },
    tags: { type: 'ARRAY', items: { type: 'STRING' } },
    scene: { type: 'STRING' },
    containsText: { type: 'BOOLEAN' },
    junk: { type: 'STRING', enum: [...JUNK_CLASSES] },
    decade: { type: 'INTEGER', nullable: true },
  },
  required: ['caption', 'tags', 'scene', 'containsText', 'junk', 'decade'],
  propertyOrdering: ['caption', 'tags', 'scene', 'containsText', 'junk', 'decade'],
};

export interface GeminiOptions {
  project: string;
  /** A Vertex AI region, or "global". */
  location?: string;
  model?: string;
  /** An OAuth access token for the project. Defaults to the machine's application default credentials. */
  accessToken?: () => Promise<string>;
  fetch?: typeof fetch;
}

function defaultToken(): () => Promise<string> {
  const credential = applicationDefault();
  let cached: { token: string; until: number } | null = null;
  return async () => {
    if (cached && Date.now() < cached.until) return cached.token;
    const { access_token: token, expires_in: seconds } = await credential.getAccessToken();
    cached = { token, until: Date.now() + Math.max(0, seconds - 60) * 1000 };
    return token;
  };
}

class CaptionError extends Error {
  constructor(
    message: string,
    readonly retry: boolean,
  ) {
    super(message);
  }
}

/** Turns the model's answer into what is stored, dropping anything out of shape. */
export function readCaption(text: string): CaptionResult {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new CaptionError('The caption was not JSON', false);
  }
  const caption = typeof raw.caption === 'string' ? raw.caption.replace(/\s+/g, ' ').trim().slice(0, MAX_CAPTION_LENGTH) : '';
  if (!caption) throw new CaptionError('The caption was empty', false);
  const tags = new Set<string>();
  for (const tag of [...(Array.isArray(raw.tags) ? raw.tags : []), raw.scene]) {
    if (typeof tag !== 'string') continue;
    const clean = normalizeTag(tag);
    if (clean && clean.length <= 40 && tags.size < MAX_TAGS) tags.add(clean);
  }
  const junk = JUNK_CLASSES.includes(raw.junk as (typeof JUNK_CLASSES)[number]) && raw.junk !== 'none' ? (raw.junk as Exclude<(typeof JUNK_CLASSES)[number], 'none'>) : null;
  const decade = typeof raw.decade === 'number' && Number.isInteger(raw.decade) && raw.decade % 10 === 0 ? raw.decade : null;
  return { caption, tags: [...tags], junk, decade };
}

/**
 * Captions pictures with Gemini on Vertex AI, in the library's own Google
 * Cloud project, whose terms keep the pictures out of training.
 */
export function geminiCaptioner(options: GeminiOptions): Captioner {
  const model = options.model ?? DEFAULT_CAPTION_MODEL;
  const location = options.location ?? DEFAULT_CAPTION_LOCATION;
  const host = location === 'global' ? 'aiplatform.googleapis.com' : `${location}-aiplatform.googleapis.com`;
  const url = `https://${host}/v1/projects/${options.project}/locations/${location}/publishers/google/models/${model}:generateContent`;
  const token = options.accessToken ?? defaultToken();
  const send = options.fetch ?? fetch;
  const revision = STEP_VERSIONS.caption.split('.').at(-1)!;

  async function once(jpeg: Buffer, kind: ItemDoc['kind']): Promise<CaptionResult> {
    const body = {
      contents: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType: 'image/jpeg', data: jpeg.toString('base64') } },
            { text: kind === 'video' ? `${PROMPT}\n\nThe picture is a frame from a home video.` : PROMPT },
          ],
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: SCHEMA,
        temperature: 0.2,
        maxOutputTokens: 1024,
        // Gemini 2 models take a token budget; Gemini 3 models refuse one and take a level.
        thinkingConfig: model.startsWith('gemini-2') ? { thinkingBudget: 0 } : { thinkingLevel: 'MINIMAL' },
      },
    };
    const response = await send(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${await token()}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 200);
      throw new CaptionError(`Gemini said ${response.status}: ${detail}`, response.status === 429 || response.status >= 500);
    }
    const answer = (await response.json()) as {
      candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string }> } }>;
      promptFeedback?: { blockReason?: string };
    };
    if (answer.promptFeedback?.blockReason) throw new CaptionError(`Gemini would not look at it: ${answer.promptFeedback.blockReason}`, false);
    const candidate = answer.candidates?.[0];
    const text = candidate?.content?.parts?.map((part) => part.text ?? '').join('') ?? '';
    if (!text) throw new CaptionError(`Gemini gave no caption (${candidate?.finishReason ?? 'no answer'})`, false);
    return readCaption(text);
  }

  return {
    version: `${model}.${revision}`,
    async caption(jpeg, context) {
      for (let attempt = 1; ; attempt++) {
        try {
          return await once(jpeg, context.kind);
        } catch (error) {
          const retry = error instanceof CaptionError ? error.retry : (error as Error).name === 'TimeoutError';
          if (!retry || attempt === 4) throw error;
          await sleep(2 ** attempt * 1000 + Math.random() * 1000);
        }
      }
    },
  };
}
