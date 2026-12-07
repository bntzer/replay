// Lets uploads be tried from start to finish on one machine. For local development only.
//
// The local Worker keeps files in its own local bucket, and the functions emulator keeps
// them in a folder, so an upload sent to one is never seen by the other. This sits in front
// of the local Worker and carries files across:
//
//   - an upload that has just been put together is copied from the bucket to the folder,
//     before the app is told it is done, so the emulator's `completeUpload` finds it;
//   - a picture or video the Worker cannot find is looked for in the folder, where the
//     emulator's processor puts what it makes, and copied into the bucket.
//
// Run the Worker on another port and this on the port the apps expect:
//
//   pnpm --filter @replay/media-worker exec wrangler dev --port 8788
//   pnpm --filter @replay/media-worker bridge

import { createWriteStream } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { getPlatformProxy } from 'wrangler';

const PORT = Number(process.env.PORT ?? 8787);
const WORKER = `http://127.0.0.1:${Number(process.env.WORKER_PORT ?? 8788)}`;
// Where the functions emulator keeps media: see `openStore` in firebase/functions/src/index.ts.
const STORE = process.env.REPLAY_LOCAL_STORE ?? path.join(os.tmpdir(), 'replay-emulator-store');
// Holds each part of an upload back this long, to see what an app does while a slow upload is under way.
const PART_DELAY_MS = Number(process.env.PART_DELAY_MS ?? 0);

const COMPLETE = /^\/(l\/[a-z0-9]{8,32})\/uploads\/([A-Za-z0-9]{20})\/complete$/;
const PART = /^\/l\/[a-z0-9]{8,32}\/uploads\/[A-Za-z0-9]{20}\/parts\/\d+$/;
const MEDIA = /^\/t\/[^/]+\/(l\/[a-z0-9]{8,32}\/[io]\/[0-9a-f]{16}\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*)$/;

const CONTENT_TYPES = {
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.m4s': 'video/iso.segment',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.heic': 'image/heic',
};

// The same rules as the import: see scripts/seed-local.mjs.
function cacheControl(key) {
  const [, , area, , ...rest] = key.split('/');
  if (area === 'o' || rest.length > 1) return 'public, max-age=31536000, immutable';
  return rest[0]?.endsWith('.m3u8') ? 'public, max-age=300' : 'public, max-age=604800';
}

const { env, dispose } = await getPlatformProxy();

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function forward(request, body) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (['host', 'connection', 'content-length', 'transfer-encoding'].includes(name)) continue;
    headers.set(name, Array.isArray(value) ? value.join(', ') : value);
  }
  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  return fetch(`${WORKER}${request.url}`, { method: request.method, headers, body: hasBody ? body : undefined, redirect: 'manual' });
}

/** Bucket to folder: an upload the Worker has just put together. */
async function carryUpload(key) {
  const object = await env.MEDIA.get(key);
  if (!object) return;
  const target = path.join(STORE, key);
  await mkdir(path.dirname(target), { recursive: true });
  await pipeline(Readable.fromWeb(object.body), createWriteStream(target));
  console.log(`upload  ${key} -> folder`);
}

/** Folder to bucket: something the emulator's processor made. True when it was there to carry. */
async function carryMedia(key) {
  const source = path.join(STORE, key);
  const info = await stat(source).catch(() => null);
  if (!info?.isFile()) return false;
  await env.MEDIA.put(key, await readFile(source), {
    httpMetadata: { contentType: CONTENT_TYPES[path.extname(key)] ?? 'application/octet-stream', cacheControl: cacheControl(key) },
  });
  console.log(`media   ${key} -> bucket`);
  return true;
}

const server = createServer(async (request, response) => {
  try {
    const { pathname } = new URL(request.url, WORKER);
    const body = await readBody(request);
    if (PART_DELAY_MS > 0 && request.method === 'PUT' && PART.test(pathname)) {
      await new Promise((resolve) => setTimeout(resolve, PART_DELAY_MS));
    }
    let upstream = await forward(request, body);

    const complete = request.method === 'POST' && COMPLETE.exec(pathname);
    if (complete && upstream.status === 200) await carryUpload(`${complete[1]}/u/${complete[2]}`);

    const media = (request.method === 'GET' || request.method === 'HEAD') && MEDIA.exec(pathname);
    if (media && upstream.status === 404 && (await carryMedia(media[1]))) {
      await upstream.body?.cancel();
      upstream = await forward(request, body);
    }

    const headers = {};
    for (const [name, value] of upstream.headers) {
      if (!['connection', 'transfer-encoding', 'content-encoding'].includes(name)) headers[name] = value;
    }
    response.writeHead(upstream.status, headers);
    if (upstream.body && request.method !== 'HEAD') await pipeline(Readable.fromWeb(upstream.body), response);
    else response.end();
  } catch (error) {
    console.error(error);
    if (!response.headersSent) response.writeHead(502, { 'Content-Type': 'text/plain' });
    response.end('The local Worker could not be reached.');
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Bridge on http://127.0.0.1:${PORT}, in front of the Worker at ${WORKER}. Emulator files in ${STORE}.`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    server.close();
    await dispose();
    process.exit(0);
  });
}
