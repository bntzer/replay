import {
  FILE_NAME_MAX_LENGTH,
  UPLOAD_PART_BYTES,
  contentTypeOf,
  generateUploadId,
  maxUploadBytes,
  mediaKindOf,
  uploadKey,
  type UploadSession,
  type UploadedPart,
} from '@replay/shared';
import { HttpError, type Env } from './env.ts';
import { UPLOAD_TICKET_TTL_SECONDS, signUploadTicket, verifyUploadTicket, verifyUploadTicketAlone, type UploadTicket } from './token.ts';

/** Who is asking, already checked to be a member of `libraryId`. */
export interface Uploader {
  libraryId: string;
  uid: string;
}

const TICKET_HEADER = 'X-Upload-Ticket';

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await request.json();
    if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    // Falls through to the error below.
  }
  throw new HttpError(400, 'invalid_request', 'Send a JSON object.');
}

async function readTicket(request: Request, secret: string, uploader: Uploader, uploadId: string): Promise<UploadTicket> {
  const ticket = await verifyUploadTicket(secret, { ...uploader, uploadId }, request.headers.get(TICKET_HEADER) ?? '');
  // Covers someone else's upload as well as a made-up one: both simply do not exist for this caller.
  if (!ticket) throw new HttpError(404, 'unknown_upload', 'No such upload.');
  return ticket;
}

/**
 * For a part sent with no sign-in: the ticket has to be one that says who started the upload
 * and has not run out. Anything else is answered as if no ticket had been sent at all.
 */
async function readTicketAlone(request: Request, secret: string, libraryId: string, uploadId: string): Promise<UploadTicket> {
  const now = Math.floor(Date.now() / 1000);
  const ticket = await verifyUploadTicketAlone(secret, { libraryId, uploadId }, request.headers.get(TICKET_HEADER) ?? '', now);
  if (ticket === 'expired') throw new HttpError(401, 'ticket_expired', 'Sign in again to carry on with this upload.');
  if (!ticket) throw new HttpError(401, 'missing_id_token', 'Send the Firebase ID token as a Bearer token.');
  return ticket;
}

const partCount = (bytes: number) => Math.max(1, Math.ceil(bytes / UPLOAD_PART_BYTES));

/** Starts an upload. Type and size are checked here, before a single byte is accepted. */
export async function createUpload(request: Request, env: Env, secret: string, uploader: Uploader): Promise<UploadSession> {
  const { fileName, bytes } = await readJson(request);
  if (typeof fileName !== 'string' || fileName.length === 0 || fileName.length > FILE_NAME_MAX_LENGTH) {
    throw new HttpError(400, 'invalid_request', 'A file name is required.');
  }
  const kind = mediaKindOf(fileName);
  if (!kind) throw new HttpError(415, 'unsupported_type', 'Only photos and videos can be added.');
  if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes <= 0) {
    throw new HttpError(400, 'invalid_request', 'The file size is required.');
  }
  if (bytes > maxUploadBytes(kind)) {
    throw new HttpError(413, 'too_large', kind === 'photo' ? 'That photo is too large.' : 'That video is too large.');
  }

  const uploadId = generateUploadId();
  const multipart = await env.MEDIA.createMultipartUpload(uploadKey(uploader.libraryId, uploadId), {
    httpMetadata: { contentType: contentTypeOf(fileName) },
    customMetadata: { uploadedBy: uploader.uid },
  });
  const expiresAt = Math.floor(Date.now() / 1000) + UPLOAD_TICKET_TTL_SECONDS;
  const ticket = await signUploadTicket(secret, { ...uploader, uploadId }, { multipartId: multipart.uploadId, bytes, expiresAt });
  return { uploadId, ticket, partBytes: UPLOAD_PART_BYTES };
}

/**
 * Takes one part. `uploader` is who signed in, or null for a part sent on its ticket alone,
 * which is how a phone sends in the background after its sign-in token has run out.
 */
export async function uploadPart(
  request: Request,
  env: Env,
  secret: string,
  libraryId: string,
  uploader: Uploader | null,
  uploadId: string,
  partNumber: number,
): Promise<UploadedPart> {
  const ticket = uploader
    ? await readTicket(request, secret, uploader, uploadId)
    : await readTicketAlone(request, secret, libraryId, uploadId);
  const parts = partCount(ticket.bytes);
  if (partNumber < 1 || partNumber > parts) throw new HttpError(400, 'invalid_part', 'No such part.');

  // The size of each part follows from the size declared up front, so the total cannot grow.
  const expected = partNumber < parts ? UPLOAD_PART_BYTES : ticket.bytes - UPLOAD_PART_BYTES * (parts - 1);
  if (Number(request.headers.get('Content-Length')) !== expected || !request.body) {
    throw new HttpError(400, 'invalid_part', 'That part is not the expected size.');
  }

  const multipart = env.MEDIA.resumeMultipartUpload(uploadKey(libraryId, uploadId), ticket.multipartId);
  try {
    const part = await multipart.uploadPart(partNumber, request.body);
    return { partNumber: part.partNumber, etag: part.etag };
  } catch {
    throw new HttpError(409, 'upload_gone', 'That upload is no longer open. Start it again.');
  }
}

export async function completeUpload(
  request: Request,
  env: Env,
  secret: string,
  uploader: Uploader,
  uploadId: string,
): Promise<{ bytes: number }> {
  const ticket = await readTicket(request, secret, uploader, uploadId);
  const { parts } = await readJson(request);
  const expected = partCount(ticket.bytes);
  if (!Array.isArray(parts) || parts.length !== expected) {
    throw new HttpError(400, 'invalid_request', 'The list of parts is incomplete.');
  }
  const uploaded: R2UploadedPart[] = parts.map((part: unknown, index) => {
    const { partNumber, etag } = (part ?? {}) as Partial<UploadedPart>;
    if (partNumber !== index + 1 || typeof etag !== 'string' || etag.length === 0 || etag.length > 200) {
      throw new HttpError(400, 'invalid_request', 'The list of parts is incomplete.');
    }
    return { partNumber, etag };
  });

  const key = uploadKey(uploader.libraryId, uploadId);
  let object: R2Object;
  try {
    object = await env.MEDIA.resumeMultipartUpload(key, ticket.multipartId).complete(uploaded);
  } catch {
    throw new HttpError(409, 'upload_gone', 'That upload could not be finished. Start it again.');
  }
  if (object.size !== ticket.bytes) {
    await env.MEDIA.delete(key);
    throw new HttpError(400, 'size_mismatch', 'The file did not arrive whole. Start it again.');
  }
  return { bytes: object.size };
}

export async function abortUpload(request: Request, env: Env, secret: string, uploader: Uploader, uploadId: string): Promise<void> {
  const ticket = await readTicket(request, secret, uploader, uploadId);
  const key = uploadKey(uploader.libraryId, uploadId);
  // Already finished or already aborted both leave nothing to do.
  await env.MEDIA.resumeMultipartUpload(key, ticket.multipartId).abort().catch(() => {});
}
