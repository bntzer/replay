import { LIBRARY_ID_PATTERN, roleIn, type MediaSession, type Role, type UploadedPart } from '@replay/shared';
import { HttpError, type Env } from './env.ts';
import { verifyIdToken } from './firebase.ts';
import { mintToken, verifyToken } from './token.ts';
import { abortUpload, completeUpload, createUpload, uploadPart, type Uploader } from './uploads.ts';

/**
 * `/t/<token>/l/<libraryId>/<i|o>/<itemId>/<file>`. `i` holds the copies made
 * for viewing and `o` the originals. Uploads in flight (`u`) are never served.
 * The token is opaque here; `verifyToken` checks it, against this library.
 */
const MEDIA_PATH =
  /^\/t\/([^/]+)\/(l\/([a-z0-9]{8,32})\/([io])\/[0-9a-f]{16}\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*)$/;

/** `/l/<libraryId>/uploads[/<uploadId>[/parts/<n>|/complete]]` */
const UPLOAD_PATH = /^\/l\/([a-z0-9]{8,32})\/uploads(?:\/([A-Za-z0-9]{20})(?:\/(complete|parts\/([1-9]\d{0,4})))?)?$/;

const DEFAULT_CACHE_CONTROL = 'public, max-age=300';
const PART_ETAG_HEADER = 'X-Part-ETag';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Range, X-Upload-Ticket',
  'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Disposition, Content-Length, Content-Range, ETag, X-Part-ETag',
  'Access-Control-Max-Age': '86400',
};

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });
}

/**
 * The receipt for a part, in a header as well as the body. An app woken after sending
 * in the background is told how the request ended and its headers, but not always its body.
 */
const partReceived = (part: UploadedPart) => json(200, part, { [PART_ETAG_HEADER]: part.etag });

const nowSeconds = () => Math.floor(Date.now() / 1000);

function requireSecret(env: Env): string {
  if (!env.TOKEN_SECRET || env.TOKEN_SECRET.length < 32) {
    throw new Error('TOKEN_SECRET is missing or shorter than 32 characters');
  }
  return env.TOKEN_SECRET;
}

/** Checks the caller's Firebase ID token and that it names them a member of this one library. */
async function requireMember(request: Request, env: Env, libraryId: string): Promise<{ uid: string; role: Role }> {
  const match = /^Bearer (.+)$/.exec(request.headers.get('Authorization') ?? '');
  if (!match) throw new HttpError(401, 'missing_id_token', 'Send the Firebase ID token as a Bearer token.');

  const claims = await verifyIdToken(match[1]!, env);
  const role = LIBRARY_ID_PATTERN.test(libraryId) ? roleIn(claims, libraryId) : null;
  if (!role) throw new HttpError(403, 'not_a_member', 'This account does not belong to that library.');
  return { uid: claims.sub!, role };
}

/** Exchanges a Firebase ID token for a media token that opens one library. */
async function createSession(request: Request, env: Env): Promise<Response> {
  const secret = requireSecret(env);
  let libraryId: unknown;
  try {
    libraryId = ((await request.json()) as { libraryId?: unknown } | null)?.libraryId;
  } catch {
    libraryId = undefined;
  }
  if (typeof libraryId !== 'string') throw new HttpError(400, 'invalid_request', 'Say which library.');

  await requireMember(request, env, libraryId);
  const session: MediaSession = await mintToken(secret, libraryId, nowSeconds());
  return json(200, session);
}

function contentRange(range: R2Range, size: number): string {
  // Read by value, not by which keys are present: the local bucket fills in all three and leaves the unused ones undefined.
  const { offset, length, suffix } = range as { offset?: number; length?: number; suffix?: number };
  let start: number;
  let end: number;
  if (suffix !== undefined) {
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = offset ?? 0;
    end = length === undefined ? size - 1 : Math.min(size, start + length) - 1;
  }
  return `bytes ${start}-${end}/${size}`;
}

function objectHeaders(object: R2Object): Headers {
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  if (!headers.has('Cache-Control')) headers.set('Cache-Control', DEFAULT_CACHE_CONTROL);
  headers.set('ETag', object.httpEtag);
  headers.set('Accept-Ranges', 'bytes');
  return headers;
}

interface MediaRequest {
  token: string;
  key: string;
  libraryId: string;
  /** Originals are large and rarely fetched, so they are not kept at the edge. */
  original: boolean;
}

async function serveMedia(request: Request, env: Env, ctx: ExecutionContext, media: MediaRequest): Promise<Response> {
  const status = await verifyToken(requireSecret(env), media.libraryId, media.token, nowSeconds());
  if (status !== 'ok') {
    throw new HttpError(401, status === 'expired' ? 'token_expired' : 'invalid_token', 'Request a new media session.');
  }
  const { key } = media;

  if (request.method === 'HEAD') {
    const object = await env.MEDIA.head(key);
    if (!object) throw new HttpError(404, 'not_found', 'No such file.');
    const headers = objectHeaders(object);
    headers.set('Content-Length', String(object.size));
    return new Response(null, { headers });
  }

  // The cache is keyed without the token, so every member of a library shares one cached
  // copy. The library is part of the key, and the cache is only reachable through this
  // function, after the token check above.
  const cache = caches.default;
  const cacheUrl = `${new URL(request.url).origin}/${key}`;
  if (!media.original) {
    const conditional = new Headers();
    for (const name of ['Range', 'If-None-Match', 'If-Modified-Since']) {
      const value = request.headers.get(name);
      if (value) conditional.set(name, value);
    }
    const cached = await cache.match(new Request(cacheUrl, { headers: conditional }));
    if (cached) return cached;
  }

  const object = await env.MEDIA.get(key, { range: request.headers, onlyIf: request.headers });
  if (!object) throw new HttpError(404, 'not_found', 'No such file.');
  const headers = objectHeaders(object);

  // No body means the client's copy is still current.
  if (!('body' in object)) return new Response(null, { status: 304, headers });

  if (request.headers.has('Range') && object.range) {
    headers.set('Content-Range', contentRange(object.range, object.size));
    return new Response(object.body, { status: 206, headers });
  }

  const response = new Response(object.body, { headers });
  if (!media.original) ctx.waitUntil(cache.put(new Request(cacheUrl), response.clone()));
  return response;
}

async function routeUpload(request: Request, env: Env, match: RegExpExecArray): Promise<Response> {
  const secret = requireSecret(env);
  const [, libraryId, uploadId, action, part] = match as unknown as [string, string, string?, string?, string?];

  // A part may come with no sign-in at all, on the strength of the ticket the upload was started
  // with. Nothing else may: starting, finishing and abandoning an upload all need the sign-in.
  if (uploadId && part && request.method === 'PUT' && !request.headers.has('Authorization')) {
    return partReceived(await uploadPart(request, env, secret, libraryId, null, uploadId, Number(part)));
  }

  const { uid } = await requireMember(request, env, libraryId);
  const uploader: Uploader = { libraryId, uid };

  if (!uploadId) {
    if (request.method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'Use POST.');
    return json(201, await createUpload(request, env, secret, uploader));
  }
  if (!action) {
    if (request.method !== 'DELETE') throw new HttpError(405, 'method_not_allowed', 'Use DELETE.');
    await abortUpload(request, env, secret, uploader, uploadId);
    return json(200, { status: 'aborted' });
  }
  if (action === 'complete') {
    if (request.method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'Use POST.');
    return json(200, await completeUpload(request, env, secret, uploader, uploadId));
  }
  if (request.method !== 'PUT') throw new HttpError(405, 'method_not_allowed', 'Use PUT.');
  return partReceived(await uploadPart(request, env, secret, libraryId, uploader, uploadId, Number(part)));
}

/** Adds CORS, and keeps tokenized responses out of shared caches between here and the viewer. */
function finalize(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(CORS_HEADERS)) headers.set(name, value);
  const cacheControl = headers.get('Cache-Control');
  if (cacheControl) headers.set('Cache-Control', cacheControl.replace(/\bpublic\b/, 'private'));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { pathname } = new URL(request.url);

  if (pathname === '/session') {
    if (request.method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'Use POST.');
    return createSession(request, env);
  }

  const media = MEDIA_PATH.exec(pathname);
  if (media) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      throw new HttpError(405, 'method_not_allowed', 'Use GET.');
    }
    return serveMedia(request, env, ctx, {
      token: media[1]!,
      key: media[2]!,
      libraryId: media[3]!,
      original: media[4] === 'o',
    });
  }

  const upload = UPLOAD_PATH.exec(pathname);
  if (upload) return routeUpload(request, env, upload);

  throw new HttpError(404, 'not_found', 'Not found.');
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
    try {
      return finalize(await route(request, env, ctx));
    } catch (error) {
      if (error instanceof HttpError) {
        return finalize(json(error.status, { error: error.code, message: error.message }));
      }
      console.error(error);
      return finalize(json(500, { error: 'internal_error', message: 'Something went wrong.' }));
    }
  },
} satisfies ExportedHandler<Env>;
