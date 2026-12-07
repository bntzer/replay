// Copies a folder made by `pnpm replay import --out <folder>` into the local R2
// bucket that `pnpm dev:worker` serves from. For local development only.
//
//   pnpm --filter @replay/media-worker seed <folder>

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { getPlatformProxy } from 'wrangler';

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

// The same rules as the import: encoded video never changes, pictures may be
// made again, playlists are replaced when a video is encoded again.
function cacheControl(key) {
  const [, , area, , ...rest] = key.split('/');
  if (area === 'o' || rest.length > 1) return 'public, max-age=31536000, immutable';
  return rest[0]?.endsWith('.m3u8') ? 'public, max-age=300' : 'public, max-age=604800';
}

const folder = process.argv[2] && path.resolve(process.env.INIT_CWD ?? process.cwd(), process.argv[2]);
if (!folder) {
  console.error('Usage: pnpm --filter @replay/media-worker seed <folder>');
  process.exit(1);
}

const entries = await readdir(folder, { recursive: true, withFileTypes: true });
const files = entries
  .filter((entry) => entry.isFile())
  .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
  .filter((key) => /^l\/[a-z0-9]{8,32}\/[io]\//.test(key));

const { env, dispose } = await getPlatformProxy();
try {
  for (const key of files) {
    await env.MEDIA.put(key, await readFile(path.join(folder, key)), {
      httpMetadata: {
        contentType: CONTENT_TYPES[path.extname(key)] ?? 'application/octet-stream',
        cacheControl: cacheControl(key),
      },
    });
  }
  console.log(`Seeded ${files.length} files into the local bucket.`);
} finally {
  await dispose();
}
