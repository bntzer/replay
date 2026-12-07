import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { SignJWT, UnsecuredJWT, exportJWK, generateKeyPair, type JWK } from 'jose';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { UPLOAD_PART_BYTES, type MediaSession, type UploadSession, type UploadedPart } from '@replay/shared';
import type { Env } from '../src/env.ts';
import { FIREBASE_JWKS_URL, clearSigningKeyCache } from '../src/firebase.ts';
import worker from '../src/index.ts';
import {
  TOKEN_TTL_SECONDS,
  TOKEN_WINDOW_SECONDS,
  UPLOAD_TICKET_TTL_SECONDS,
  mintToken,
  signUploadTicket,
  verifyToken,
} from '../src/token.ts';

const ORIGIN = 'https://media.example.com';
const PROJECT = env.FIREBASE_PROJECT_ID;
// Two families share the bucket. The Smiths' files must stay with the Smiths.
const SMITH = 'smithfamily1';
const JONES = 'jonesfamily1';
const ITEM = `l/${SMITH}/i/0123456789abcdef`;
const ORIGINAL = `l/${SMITH}/o/0123456789abcdef/original.jpg`;
const member = (libraryId: string, role = 'member') => ({ libs: { [libraryId]: role } });

type SigningKey = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
const keys: Array<{ kid: string; privateKey: SigningKey; jwk: JWK }> = [];
/** Key IDs currently "published by Google". */
let published: string[] = [];
let jwksFetches = 0;

async function call(path: string, init: RequestInit = {}, overrides: Partial<Env> = {}): Promise<Response> {
  const ctx = createExecutionContext();
  const request = new Request(`${ORIGIN}${path}`, init) as Request<unknown, IncomingRequestCfProperties>;
  const response = await worker.fetch(request, { ...env, ...overrides }, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

interface TokenOptions {
  claims?: Record<string, unknown>;
  subject?: string;
  kid?: string;
  audience?: string;
  issuer?: string;
  expiresIn?: string;
}

async function idToken(options: TokenOptions = {}): Promise<string> {
  const key = keys.find((k) => k.kid === (options.kid ?? 'key-1'))!;
  return new SignJWT(options.claims ?? member(SMITH))
    .setProtectedHeader({ alg: 'RS256', kid: key.kid })
    .setSubject(options.subject ?? 'user-1')
    .setAudience(options.audience ?? PROJECT)
    .setIssuer(options.issuer ?? `https://securetoken.google.com/${PROJECT}`)
    .setIssuedAt()
    .setExpirationTime(options.expiresIn ?? '1h')
    .sign(key.privateKey);
}

const session = (token: string, overrides: Partial<Env> = {}, libraryId: unknown = SMITH) =>
  call(
    '/session',
    { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ libraryId }) },
    overrides,
  );

async function mediaToken(libraryId = SMITH): Promise<string> {
  const response = await session(await idToken({ claims: member(libraryId) }), {}, libraryId);
  return ((await response.json()) as MediaSession).token;
}

beforeAll(async () => {
  for (const kid of ['key-1', 'key-2', 'rogue']) {
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    keys.push({ kid, privateKey, jwk: { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' } });
  }
});

beforeEach(() => {
  clearSigningKeyCache();
  published = ['key-1'];
  jwksFetches = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== FIREBASE_JWKS_URL) throw new Error(`unexpected fetch to ${url}`);
    jwksFetches += 1;
    return Response.json(
      { keys: keys.filter((k) => published.includes(k.kid)).map((k) => k.jwk) },
      { headers: { 'Cache-Control': 'public, max-age=3600' } },
    );
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('POST /session', () => {
  it('gives a member a media token for their library that lasts up to twelve hours', async () => {
    const before = Math.floor(Date.now() / 1000);
    const response = await session(await idToken());
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const body = (await response.json()) as MediaSession;
    // Between six and twelve hours, ending on a six-hour mark.
    expect(body.expiresAt).toBeGreaterThanOrEqual(before + TOKEN_WINDOW_SECONDS);
    expect(body.expiresAt).toBeLessThanOrEqual(before + TOKEN_TTL_SECONDS + 5);
    expect(body.expiresAt % TOKEN_WINDOW_SECONDS).toBe(0);
    // Asking again gives the same token, so picture addresses stay the same and can be cached.
    expect(await (await session(await idToken())).json()).toEqual(body);
    expect(await verifyToken(env.TOKEN_SECRET, SMITH, body.token, before)).toBe('ok');
    expect(await verifyToken(env.TOKEN_SECRET, JONES, body.token, before)).toBe('invalid');
  });

  it('turns away accounts that do not belong to the library asked for', async () => {
    const strangers = [
      {},
      { libs: {} },
      member(JONES, 'owner'),
      // Claims from before libraries existed.
      { member: true, admin: true },
      { libs: { [SMITH]: 'emperor' } },
      { libs: [SMITH] },
      { libs: SMITH },
    ];
    for (const claims of strangers) {
      const response = await session(await idToken({ claims }));
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: 'not_a_member' });
    }
  });

  it('needs to be told which library, and only accepts a real library ID', async () => {
    const token = await idToken();
    for (const libraryId of [7, null, [SMITH]]) {
      expect((await session(token, {}, libraryId)).status).toBe(400);
    }
    expect((await session(await idToken({ claims: { libs: { short: 'owner' } } }), {}, 'short')).status).toBe(403);
    // A name every object has must not read as membership.
    expect((await session(await idToken({ claims: { libs: {} } }), {}, 'constructor')).status).toBe(403);
    expect((await session(await idToken({ claims: { libs: { '../x': 'owner' } } }), {}, '../x')).status).toBe(403);
    const noBody = await call('/session', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
    expect(noBody.status).toBe(400);
  });

  it('rejects tokens that Firebase did not issue for this project', async () => {
    const forged = [
      await idToken({ kid: 'rogue' }),
      await idToken({ audience: 'another-project' }),
      await idToken({ issuer: 'https://securetoken.google.com/another-project' }),
      new UnsecuredJWT(member(SMITH)).setSubject('user-1').setAudience(PROJECT).setExpirationTime('1h').encode(),
      'not-a-token',
    ];
    for (const token of forged) {
      const response = await session(token);
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ error: 'invalid_id_token' });
    }
  });

  it('rejects expired ID tokens and requests without one', async () => {
    const expired = await session(await idToken({ expiresIn: '-1m' }));
    expect(expired.status).toBe(401);
    expect(await expired.json()).toMatchObject({ error: 'id_token_expired' });

    const missing = await call('/session', { method: 'POST', body: JSON.stringify({ libraryId: SMITH }) });
    expect(missing.status).toBe(401);
    expect(await missing.json()).toMatchObject({ error: 'missing_id_token' });

    expect((await call('/session')).status).toBe(405);
  });

  it('caches the signing keys and refetches once when Google rotates them', async () => {
    await session(await idToken());
    await session(await idToken());
    expect(jwksFetches).toBe(1);

    published = ['key-2'];
    expect((await session(await idToken({ kid: 'key-2' }))).status).toBe(200);
    expect(jwksFetches).toBe(2);
  });

  it('accepts unsigned emulator tokens only when the development switch is on', async () => {
    const unsigned = new UnsecuredJWT(member(SMITH))
      .setSubject('user-1')
      .setAudience(PROJECT)
      .setExpirationTime('1h')
      .encode();
    expect((await session(unsigned)).status).toBe(401);
    expect((await session(unsigned, { INSECURE_ACCEPT_EMULATOR_TOKENS: 'true' })).status).toBe(200);
    expect((await session(unsigned, { INSECURE_ACCEPT_EMULATOR_TOKENS: 'false' })).status).toBe(401);
  });

  it('fails closed when the signing secret is missing or weak', async () => {
    const response = await session(await idToken(), { TOKEN_SECRET: 'short' });
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: 'internal_error' });
  });
});

describe('media', () => {
  const playlist = '#EXTM3U\n#EXT-X-VERSION:7\n';

  beforeEach(async () => {
    await env.MEDIA.put(`${ITEM}/master.m3u8`, playlist, {
      httpMetadata: { contentType: 'application/vnd.apple.mpegurl', cacheControl: 'public, max-age=300' },
    });
    await env.MEDIA.put(`${ITEM}/rev1/480p/00000.m4s`, '0123456789', {
      httpMetadata: { contentType: 'video/iso.segment', cacheControl: 'public, max-age=31536000, immutable' },
    });
    await env.MEDIA.put(ORIGINAL, 'the original', {
      httpMetadata: {
        contentType: 'image/jpeg',
        contentDisposition: 'attachment; filename="IMG_0001.jpg"',
        cacheControl: 'public, max-age=31536000, immutable',
      },
    });
    await env.MEDIA.put(`l/${SMITH}/u/ABCDEFGHJKLMNPQRSTUV`, 'still arriving');
  });

  it('serves files to a valid token, without letting shared caches keep them', async () => {
    const token = await mediaToken();
    const response = await call(`/t/${token}/${ITEM}/master.m3u8`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(playlist);
    expect(response.headers.get('Content-Type')).toBe('application/vnd.apple.mpegurl');
    expect(response.headers.get('Cache-Control')).toBe('private, max-age=300');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(response.headers.get('ETag')).toBeTruthy();

    const segment = await call(`/t/${token}/${ITEM}/rev1/480p/00000.m4s`);
    expect(segment.headers.get('Cache-Control')).toBe('private, max-age=31536000, immutable');
    expect(await segment.text()).toBe('0123456789');
  });

  it('hands over originals as downloads, without keeping them at the edge', async () => {
    const token = await mediaToken();
    const response = await call(`/t/${token}/${ORIGINAL}`);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Disposition')).toBe('attachment; filename="IMG_0001.jpg"');
    expect(await response.text()).toBe('the original');

    await env.MEDIA.delete(ORIGINAL);
    expect((await call(`/t/${token}/${ORIGINAL}`)).status).toBe(404);
  });

  it('opens nothing in another library, whatever the token', async () => {
    const jones = await mediaToken(JONES);
    const smith = await mediaToken(SMITH);
    await env.MEDIA.put(`l/${JONES}/i/0123456789abcdef/thumb.jpg`, 'jones', { httpMetadata: { contentType: 'image/jpeg' } });

    // Warm the edge copy first, so a cache hit cannot hide a missing check.
    await (await call(`/t/${smith}/${ITEM}/rev1/480p/00000.m4s`)).arrayBuffer();

    for (const path of [`${ITEM}/master.m3u8`, `${ITEM}/rev1/480p/00000.m4s`, ORIGINAL]) {
      const response = await call(`/t/${jones}/${path}`);
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ error: 'invalid_token' });
      expect((await call(`/t/${jones}/${path}`, { method: 'HEAD' })).status).toBe(401);
    }
    expect((await call(`/t/${smith}/l/${JONES}/i/0123456789abcdef/thumb.jpg`)).status).toBe(401);
    expect((await call(`/t/${jones}/l/${JONES}/i/0123456789abcdef/thumb.jpg`)).status).toBe(200);
  });

  it('keeps a shared edge copy that still requires a token to reach', async () => {
    const token = await mediaToken();
    const path = `${ITEM}/rev1/480p/00000.m4s`;
    await (await call(`/t/${token}/${path}`)).arrayBuffer();

    // Gone from the bucket, but the edge copy answers.
    await env.MEDIA.delete(path);
    const cached = await call(`/t/${token}/${path}`);
    expect(cached.status).toBe(200);
    expect(await cached.text()).toBe('0123456789');

    expect((await call(`/${path}`)).status).toBe(404);
    expect((await call(`/t/bad/${path}`)).status).toBe(401);
  });

  it('supports range and HEAD requests', async () => {
    const token = await mediaToken();
    const url = `/t/${token}/${ITEM}/rev1/480p/00000.m4s`;

    const range = await call(url, { headers: { Range: 'bytes=2-5' } });
    expect(range.status).toBe(206);
    expect(range.headers.get('Content-Range')).toBe('bytes 2-5/10');
    expect(await range.text()).toBe('2345');

    // What a video element asks for first, then the tail of the file, then a few bytes from the front.
    for (const [asked, answered, body] of [
      ['bytes=0-', 'bytes 0-9/10', '0123456789'],
      ['bytes=4-', 'bytes 4-9/10', '456789'],
      ['bytes=-3', 'bytes 7-9/10', '789'],
      ['bytes=0-3', 'bytes 0-3/10', '0123'],
      ['bytes=8-99', 'bytes 8-9/10', '89'],
    ] as const) {
      const part = await call(url, { headers: { Range: asked } });
      expect(part.status, asked).toBe(206);
      expect(part.headers.get('Content-Range'), asked).toBe(answered);
      expect(await part.text(), asked).toBe(body);
    }

    const head = await call(url, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('Content-Type')).toBe('video/iso.segment');
    expect(await head.text()).toBe('');
  });

  it('answers a matching ETag with 304', async () => {
    const token = await mediaToken();
    const url = `/t/${token}/${ITEM}/master.m3u8`;
    const etag = (await env.MEDIA.head(`${ITEM}/master.m3u8`))!.httpEtag;
    const response = await call(url, { headers: { 'If-None-Match': etag } });
    expect(response.status).toBe(304);
  });

  it('rejects missing, tampered and expired tokens', async () => {
    const now = Math.floor(Date.now() / 1000);
    const { token } = await mintToken(env.TOKEN_SECRET, SMITH, now);
    const [expiry, signature] = token.split('.') as [string, string];
    const path = `${ITEM}/master.m3u8`;

    const cases: Array<[string, string]> = [
      [`${Number(expiry) + 3600}.${signature}`, 'invalid_token'],
      [`${expiry}.${signature.slice(0, -2)}AA`, 'invalid_token'],
      [(await mintToken('another-secret-that-is-also-32-characters', SMITH, now)).token, 'invalid_token'],
      ['garbage', 'invalid_token'],
      [(await mintToken(env.TOKEN_SECRET, SMITH, now - TOKEN_TTL_SECONDS - 1)).token, 'token_expired'],
    ];
    for (const [candidate, error] of cases) {
      const response = await call(`/t/${candidate}/${path}`);
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ error });
    }
  });

  it('returns 404 for unknown files and for anything that is not an item', async () => {
    const token = await mediaToken();
    expect((await call(`/t/${token}/${ITEM}/missing.m4s`)).status).toBe(404);
    expect((await call(`/t/${token}/secrets/key.txt`)).status).toBe(404);
    expect((await call(`/t/${token}/${ITEM}/%2e%2e%2f%2e%2e%2fsecrets%2fkey.txt`)).status).toBe(404);
    expect((await call(`/t/${token}/l/${SMITH}/i/not-an-item-id/master.m3u8`)).status).toBe(404);
    // Uploads that are still arriving are never served.
    expect((await call(`/t/${token}/l/${SMITH}/u/ABCDEFGHJKLMNPQRSTUV`)).status).toBe(404);
    // The layout from before libraries existed.
    expect((await call(`/t/${token}/v/0123456789abcdef/master.m3u8`)).status).toBe(404);
    expect((await call('/')).status).toBe(404);
    expect((await call(`/t/${token}/${ITEM}/master.m3u8`, { method: 'DELETE' })).status).toBe(405);
  });

  it('answers CORS preflight', async () => {
    const response = await call('/session', { method: 'OPTIONS' });
    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');
    expect(response.headers.get('Access-Control-Allow-Headers')).toContain('Range');
    expect(response.headers.get('Access-Control-Allow-Headers')).toContain('X-Upload-Ticket');
    expect(response.headers.get('Access-Control-Allow-Methods')).toContain('PUT');
  });
});

describe('uploads', () => {
  const uploads = `/l/${SMITH}/uploads`;

  const start = async (fileName: string, bytes: number, token?: string) =>
    call(uploads, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token ?? (await idToken())}` },
      body: JSON.stringify({ fileName, bytes }),
    });

  const sendPart = async (upload: UploadSession, partNumber: number, body: Uint8Array | string, token?: string) =>
    call(`${uploads}/${upload.uploadId}/parts/${partNumber}`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token ?? (await idToken())}`,
        'X-Upload-Ticket': upload.ticket,
        'Content-Length': String(body.length),
      },
      body,
    });

  const finish = async (upload: UploadSession, parts: UploadedPart[], token?: string) =>
    call(`${uploads}/${upload.uploadId}/complete`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token ?? (await idToken())}`, 'X-Upload-Ticket': upload.ticket },
      body: JSON.stringify({ parts }),
    });

  it('takes a file in parts and stores it under the library', async () => {
    const first = new Uint8Array(UPLOAD_PART_BYTES).fill(1);
    const second = new Uint8Array(1000).fill(2);
    const response = await start('IMG_0001.HEIC', first.length + second.length);
    expect(response.status).toBe(201);
    const upload = (await response.json()) as UploadSession;
    expect(upload.uploadId).toMatch(/^[A-Za-z0-9]{20}$/);
    expect(upload.partBytes).toBe(UPLOAD_PART_BYTES);

    const parts: UploadedPart[] = [];
    for (const [index, body] of [first, second].entries()) {
      const sent = await sendPart(upload, index + 1, body);
      expect(sent.status).toBe(200);
      parts.push((await sent.json()) as UploadedPart);
    }
    const done = await finish(upload, parts);
    expect(done.status).toBe(200);
    expect(await done.json()).toEqual({ bytes: first.length + second.length });

    const stored = await env.MEDIA.head(`l/${SMITH}/u/${upload.uploadId}`);
    expect(stored?.size).toBe(first.length + second.length);
    expect(stored?.httpMetadata?.contentType).toBe('image/heic');
    expect(stored?.customMetadata?.uploadedBy).toBe('user-1');
  });

  it('refuses files that are not photos or videos, or are too large', async () => {
    const wrongType = await start('taxes.pdf', 1000);
    expect(wrongType.status).toBe(415);
    expect(await wrongType.json()).toMatchObject({ error: 'unsupported_type' });

    const hugePhoto = await start('poster.jpg', 300 * 1024 * 1024);
    expect(hugePhoto.status).toBe(413);
    const hugeVideo = await start('tape.mp4', 5 * 1024 * 1024 * 1024);
    expect(hugeVideo.status).toBe(413);
    expect((await start('clip.mp4', 300 * 1024 * 1024)).status).toBe(201);

    for (const body of [{ fileName: 'a.jpg' }, { fileName: 'a.jpg', bytes: 0 }, { fileName: 'a.jpg', bytes: 1.5 }, { bytes: 10 }, { fileName: '', bytes: 10 }]) {
      const response = await call(uploads, {
        method: 'POST',
        headers: { Authorization: `Bearer ${await idToken()}` },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
    }
  });

  it('is for members of that library only', async () => {
    const outsiders = [await idToken({ claims: member(JONES, 'owner') }), await idToken({ claims: {} })];
    for (const token of outsiders) {
      const response = await start('a.jpg', 10, token);
      expect(response.status).toBe(403);
    }
    const anonymous = await call(uploads, { method: 'POST', body: JSON.stringify({ fileName: 'a.jpg', bytes: 10 }) });
    expect(anonymous.status).toBe(401);
  });

  it('lets nobody else add to or finish an upload, in any library', async () => {
    const upload = (await (await start('a.jpg', 10)).json()) as UploadSession;
    const bob = await idToken({ subject: 'user-2' });

    const stolen = await sendPart(upload, 1, '0123456789', bob);
    expect(stolen.status).toBe(404);
    expect((await finish(upload, [{ partNumber: 1, etag: 'x' }], bob)).status).toBe(404);

    // The same ticket presented against another library's path.
    const jones = await idToken({ claims: member(JONES) });
    const moved = await call(`/l/${JONES}/uploads/${upload.uploadId}/parts/1`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${jones}`, 'X-Upload-Ticket': upload.ticket, 'Content-Length': '10' },
      body: '0123456789',
    });
    expect(moved.status).toBe(404);

    // A forged or missing ticket.
    const forged = { ...upload, ticket: upload.ticket.replace(/.$/, (last) => (last === 'A' ? 'B' : 'A')) };
    expect((await sendPart(forged, 1, '0123456789')).status).toBe(404);
    expect((await sendPart({ ...upload, ticket: '' }, 1, '0123456789')).status).toBe(404);
  });

  it('holds an upload to the size it declared', async () => {
    const upload = (await (await start('a.jpg', 10)).json()) as UploadSession;
    expect((await sendPart(upload, 1, '0123456789ABCDEF')).status).toBe(400);
    expect((await sendPart(upload, 2, '0123456789')).status).toBe(400);
    expect((await sendPart(upload, 0, '0123456789')).status).toBe(404);

    const sent = await sendPart(upload, 1, '0123456789');
    const part = (await sent.json()) as UploadedPart;
    expect((await finish(upload, [])).status).toBe(400);
    expect((await finish(upload, [part, { partNumber: 2, etag: 'x' }])).status).toBe(400);
    expect((await finish(upload, [part])).status).toBe(200);
  });

  describe('on the ticket alone', () => {
    /** A part with no sign-in, as a phone sends it in the background. */
    const sendPartAlone = (upload: Pick<UploadSession, 'uploadId' | 'ticket'>, partNumber: number, body: string, library = SMITH) =>
      call(`/l/${library}/uploads/${upload.uploadId}/parts/${partNumber}`, {
        method: 'PUT',
        headers: { 'X-Upload-Ticket': upload.ticket, 'Content-Length': String(body.length) },
        body,
      });

    /** An upload opened behind the Worker's back, with a ticket made to order. */
    const issue = async (expiresAt?: number) => {
      const uploadId = 'ABCDEFGHJKLMNPQRSTUV';
      const multipart = await env.MEDIA.createMultipartUpload(`l/${SMITH}/u/${uploadId}`);
      const ticket = await signUploadTicket(
        env.TOKEN_SECRET,
        { libraryId: SMITH, uploadId, uid: 'user-1' },
        { multipartId: multipart.uploadId, bytes: 10, ...(expiresAt === undefined ? {} : { expiresAt }) },
      );
      return { uploadId, ticket, partBytes: UPLOAD_PART_BYTES } satisfies UploadSession;
    };

    it('takes the parts of an upload without the sign-in, for two days', async () => {
      const before = Math.floor(Date.now() / 1000);
      const upload = (await (await start('IMG_0002.MOV', 10)).json()) as UploadSession;
      const payload = JSON.parse(atob(upload.ticket.split('.')[0]!.replaceAll('-', '+').replaceAll('_', '/'))) as { u: string; e: number };
      expect(payload.u).toBe('user-1');
      expect(payload.e).toBeGreaterThanOrEqual(before + UPLOAD_TICKET_TTL_SECONDS);
      expect(payload.e).toBeLessThanOrEqual(before + UPLOAD_TICKET_TTL_SECONDS + 5);

      const sent = await sendPartAlone(upload, 1, '0123456789');
      expect(sent.status).toBe(200);
      const part = (await sent.json()) as UploadedPart;
      // The receipt is in a header too, for an app that is only told how the request ended.
      expect(sent.headers.get('X-Part-ETag')).toBe(part.etag);

      // Finishing is still for the person who started it, signed in.
      expect((await finish(upload, [part])).status).toBe(200);
      const stored = await env.MEDIA.head(`l/${SMITH}/u/${upload.uploadId}`);
      expect(stored?.size).toBe(10);
      expect(stored?.customMetadata?.uploadedBy).toBe('user-1');
    });

    it('does nothing but take parts', async () => {
      const upload = (await (await start('a.jpg', 10)).json()) as UploadSession;
      const part = (await (await sendPartAlone(upload, 1, '0123456789')).json()) as UploadedPart;
      const ticket = { 'X-Upload-Ticket': upload.ticket };

      const finished = await call(`${uploads}/${upload.uploadId}/complete`, { method: 'POST', headers: ticket, body: JSON.stringify({ parts: [part] }) });
      expect(finished.status).toBe(401);
      expect(await finished.json()).toMatchObject({ error: 'missing_id_token' });
      expect((await call(`${uploads}/${upload.uploadId}`, { method: 'DELETE', headers: ticket })).status).toBe(401);
      expect((await call(uploads, { method: 'POST', headers: ticket, body: JSON.stringify({ fileName: 'b.jpg', bytes: 10 }) })).status).toBe(401);
      expect((await call('/session', { method: 'POST', headers: ticket, body: JSON.stringify({ libraryId: SMITH }) })).status).toBe(401);
      // The upload is untouched, and still the uploader's to finish.
      expect((await finish(upload, [part])).status).toBe(200);
    });

    it('is held to the upload, the library and the size the ticket was issued for', async () => {
      const upload = (await (await start('a.jpg', 10)).json()) as UploadSession;
      const other = (await (await start('b.jpg', 10)).json()) as UploadSession;

      const refused = [
        await sendPartAlone({ uploadId: other.uploadId, ticket: upload.ticket }, 1, '0123456789'),
        await sendPartAlone(upload, 1, '0123456789', JONES),
        await sendPartAlone({ ...upload, ticket: upload.ticket.replace(/.$/, (last) => (last === 'A' ? 'B' : 'A')) }, 1, '0123456789'),
        await sendPartAlone({ ...upload, ticket: '' }, 1, '0123456789'),
        await sendPartAlone({ ...upload, ticket: 'garbage' }, 1, '0123456789'),
      ];
      for (const response of refused) {
        expect(response.status).toBe(401);
        expect(await response.json()).toMatchObject({ error: 'missing_id_token' });
      }
      expect((await sendPartAlone(upload, 1, '0123456789ABCDEF')).status).toBe(400);
      expect((await sendPartAlone(upload, 2, '0123456789')).status).toBe(400);
      expect((await sendPartAlone(upload, 1, '0123456789')).status).toBe(200);
    });

    it('cannot name a different uploader', async () => {
      const upload = (await (await start('a.jpg', 10)).json()) as UploadSession;
      const [payload, signature] = upload.ticket.split('.') as [string, string];
      const claims = JSON.parse(atob(payload.replaceAll('-', '+').replaceAll('_', '/'))) as Record<string, unknown>;
      const rewritten = btoa(JSON.stringify({ ...claims, u: 'user-2' })).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
      expect((await sendPartAlone({ ...upload, ticket: `${rewritten}.${signature}` }, 1, '0123456789')).status).toBe(401);
    });

    it('stops working once the ticket has run out, until the uploader signs in', async () => {
      const upload = await issue(Math.floor(Date.now() / 1000) - 1);
      const late = await sendPartAlone(upload, 1, '0123456789');
      expect(late.status).toBe(401);
      expect(await late.json()).toMatchObject({ error: 'ticket_expired' });
      expect((await sendPart(upload, 1, '0123456789')).status).toBe(200);
    });

    it('leaves tickets from before this as they were: good with the sign-in, and not without', async () => {
      const upload = await issue();
      const alone = await sendPartAlone(upload, 1, '0123456789');
      expect(alone.status).toBe(401);
      expect(await alone.json()).toMatchObject({ error: 'missing_id_token' });

      const sent = await sendPart(upload, 1, '0123456789');
      expect(sent.status).toBe(200);
      expect((await finish(upload, [(await sent.json()) as UploadedPart])).status).toBe(200);
    });

    it('is not a way in for a sign-in that has gone bad', async () => {
      const upload = (await (await start('a.jpg', 10)).json()) as UploadSession;
      // A sign-in is checked whenever one is sent, ticket or no ticket.
      expect((await sendPart(upload, 1, '0123456789', await idToken({ expiresIn: '-1m' }))).status).toBe(401);
      expect((await sendPart(upload, 1, '0123456789', await idToken({ claims: {} }))).status).toBe(403);
    });
  });

  it('can be abandoned', async () => {
    const upload = (await (await start('a.jpg', 10)).json()) as UploadSession;
    const aborted = await call(`${uploads}/${upload.uploadId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${await idToken()}`, 'X-Upload-Ticket': upload.ticket },
    });
    expect(aborted.status).toBe(200);
    expect((await sendPart(upload, 1, '0123456789')).status).toBe(409);
    expect(await env.MEDIA.head(`l/${SMITH}/u/${upload.uploadId}`)).toBeNull();
  });
});
