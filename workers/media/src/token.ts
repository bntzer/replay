import type { MediaSession } from '@replay/shared';

export const TOKEN_TTL_SECONDS = 12 * 60 * 60;

/** `<expiry in unix seconds>.<base64url HMAC-SHA256>` */
const TOKEN_PATTERN = /^(\d{10,12})\.([A-Za-z0-9_-]{43})$/;
const TICKET_PATTERN = /^([A-Za-z0-9_-]{1,2000})\.([A-Za-z0-9_-]{43})$/;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The library is part of what is signed, so a token for one library opens nothing in another. */
const tokenMessage = (libraryId: string, expiresAt: number) => `replay-media:v2:${libraryId}:${expiresAt}`;

let cachedKey: { secret: string; key: CryptoKey } | null = null;

async function signingKey(secret: string): Promise<CryptoKey> {
  if (cachedKey?.secret === secret) return cachedKey.key;
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
  cachedKey = { secret, key };
  return key;
}

function toBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function sign(secret: string, message: string): Promise<string> {
  return toBase64Url(await crypto.subtle.sign('HMAC', await signingKey(secret), encoder.encode(message)));
}

async function verify(secret: string, message: string, signature: string): Promise<boolean> {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = fromBase64Url(signature);
  } catch {
    return false;
  }
  // `verify` compares in constant time.
  return crypto.subtle.verify('HMAC', await signingKey(secret), bytes, encoder.encode(message));
}

/**
 * Tokens expire on six-hour marks, between six and twelve hours out. Everyone
 * asking within the same six hours gets the same token, and so the same
 * addresses for pictures, which is what lets a browser reuse what it has
 * already fetched.
 */
export const TOKEN_WINDOW_SECONDS = TOKEN_TTL_SECONDS / 2;

export async function mintToken(secret: string, libraryId: string, nowSec: number): Promise<MediaSession> {
  const expiresAt = (Math.floor(nowSec / TOKEN_WINDOW_SECONDS) + 2) * TOKEN_WINDOW_SECONDS;
  return { token: `${expiresAt}.${await sign(secret, tokenMessage(libraryId, expiresAt))}`, expiresAt };
}

export type TokenStatus = 'ok' | 'expired' | 'invalid';

export async function verifyToken(secret: string, libraryId: string, token: string, nowSec: number): Promise<TokenStatus> {
  const match = TOKEN_PATTERN.exec(token);
  if (!match) return 'invalid';
  const expiresAt = Number(match[1]);
  if (!(await verify(secret, tokenMessage(libraryId, expiresAt), match[2]!))) return 'invalid';
  return expiresAt > nowSec ? 'ok' : 'expired';
}

/** How long a ticket is enough, on its own, to send parts of the upload it was issued for. */
export const UPLOAD_TICKET_TTL_SECONDS = 48 * 60 * 60;

/** What an upload was started with. The Worker keeps no state, so the uploader carries this, signed. */
export interface UploadTicket {
  multipartId: string;
  /** The size the uploader declared, which the finished file must match. */
  bytes: number;
  /**
   * Unix seconds until which the ticket alone, with no sign-in, is enough to send parts.
   * A phone sending in the background can be at it for longer than a sign-in token lasts.
   * Absent from tickets issued before that was possible, which always need the sign-in.
   */
  expiresAt?: number;
}

interface TicketScope {
  libraryId: string;
  uploadId: string;
  /** The account that started the upload. Nobody else can add to it or finish it. */
  uid: string;
}

const ticketMessage = (scope: TicketScope, payload: string) =>
  `replay-upload:v1:${scope.libraryId}:${scope.uploadId}:${scope.uid}:${payload}`;

interface TicketPayload {
  m?: unknown;
  b?: unknown;
  /** The uploader and the expiry, on tickets that can be used without signing in. */
  u?: unknown;
  e?: unknown;
}

function readPayload(payload: string): TicketPayload | null {
  try {
    const value: unknown = JSON.parse(decoder.decode(fromBase64Url(payload)));
    return value && typeof value === 'object' ? (value as TicketPayload) : null;
  } catch {
    return null;
  }
}

function ticketFrom({ m, b, e }: TicketPayload): UploadTicket | null {
  if (typeof m !== 'string' || typeof b !== 'number') return null;
  return typeof e === 'number' ? { multipartId: m, bytes: b, expiresAt: e } : { multipartId: m, bytes: b };
}

export async function signUploadTicket(secret: string, scope: TicketScope, ticket: UploadTicket): Promise<string> {
  const body =
    ticket.expiresAt === undefined
      ? { m: ticket.multipartId, b: ticket.bytes }
      : { m: ticket.multipartId, b: ticket.bytes, u: scope.uid, e: ticket.expiresAt };
  const payload = toBase64Url(encoder.encode(JSON.stringify(body)));
  return `${payload}.${await sign(secret, ticketMessage(scope, payload))}`;
}

/** Checks a ticket presented by someone who has also signed in: `scope.uid` is who they are. */
export async function verifyUploadTicket(secret: string, scope: TicketScope, text: string): Promise<UploadTicket | null> {
  const match = TICKET_PATTERN.exec(text);
  if (!match || !(await verify(secret, ticketMessage(scope, match[1]!), match[2]!))) return null;
  const payload = readPayload(match[1]!);
  return payload && ticketFrom(payload);
}

/**
 * Checks a ticket presented on its own. Who started the upload is read from the ticket,
 * which is only believed because the signature covers it. `null` covers every ticket that
 * cannot be used this way: forged, for another upload, or issued without an expiry.
 */
export async function verifyUploadTicketAlone(
  secret: string,
  scope: Omit<TicketScope, 'uid'>,
  text: string,
  nowSec: number,
): Promise<UploadTicket | 'expired' | null> {
  const match = TICKET_PATTERN.exec(text);
  const payload = match && readPayload(match[1]!);
  if (!match || !payload || typeof payload.u !== 'string' || typeof payload.e !== 'number') return null;
  if (!(await verify(secret, ticketMessage({ ...scope, uid: payload.u }, match[1]!), match[2]!))) return null;
  const ticket = ticketFrom(payload);
  if (!ticket) return null;
  return payload.e > nowSec ? ticket : 'expired';
}
