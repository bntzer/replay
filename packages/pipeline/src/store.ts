import { createReadStream, createWriteStream } from 'node:fs';
import { cp, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  CopyObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { originalPrefix, viewPrefix } from '@replay/shared';

const CONTENT_TYPES: Record<string, string> = {
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.m4s': 'video/iso.segment',
  '.mp4': 'video/mp4',
  '.jpg': 'image/jpeg',
};

/** Files inside a revision directory never change, and neither do originals. */
export const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';
/** The master playlist is replaced in place when a video is encoded again. */
export const SHORT_CACHE = 'public, max-age=300';
/**
 * Pictures made for viewing. Long enough that browsing does not keep asking
 * for them, short enough that a photo processed again shows up within a week.
 */
export const PICTURE_CACHE = 'public, max-age=604800';

export interface R2Config {
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
}

export interface ObjectMeta {
  cacheControl: string;
  /** Worked out from the key's extension when not given. */
  contentType?: string;
  /** Offers the file under this name when it is downloaded. */
  downloadName?: string;
}

export interface MediaStore {
  /** Human-readable destination for log lines. */
  readonly label: string;
  put(key: string, file: string, meta: ObjectMeta): Promise<void>;
  /** Size in bytes, or null when there is no such object. */
  size(key: string): Promise<number | null>;
  copy(fromKey: string, toKey: string, meta: ObjectMeta): Promise<void>;
  read(key: string): Promise<Readable>;
  /** Something ffmpeg can open and seek in: a path, or a link that works for `ttlSec`. */
  locate(key: string, ttlSec: number): Promise<string>;
  list(prefix: string): Promise<string[]>;
  delete(keys: string[]): Promise<void>;
}

export function contentTypeFor(file: string): string {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
}

/** `attachment; filename=...` that survives any file name a camera or a person came up with. */
export function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/** Above this, files are sent in parts rather than held in memory. */
const BUFFERED_UPLOAD_LIMIT = 32 * 1024 * 1024;

export class R2Store implements MediaStore {
  readonly label: string;
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: R2Config) {
    this.bucket = config.bucket;
    this.label = `R2 bucket ${config.bucket}`;
    this.client = new S3Client({
      region: 'auto',
      endpoint: config.endpoint,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
      // R2 does not accept the streaming checksum trailers the SDK adds by default.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  private headers(key: string, meta: ObjectMeta) {
    return {
      Bucket: this.bucket,
      Key: key,
      ContentType: meta.contentType ?? contentTypeFor(key),
      CacheControl: meta.cacheControl,
      ...(meta.downloadName ? { ContentDisposition: contentDisposition(meta.downloadName) } : {}),
    };
  }

  async put(key: string, file: string, meta: ObjectMeta): Promise<void> {
    const { size } = await stat(file);
    if (size <= BUFFERED_UPLOAD_LIMIT) {
      // Small files go in one request from a buffer, which keeps retries simple.
      await this.client.send(new PutObjectCommand({ ...this.headers(key, meta), Body: await readFile(file) }));
      return;
    }
    await new Upload({
      client: this.client,
      params: { ...this.headers(key, meta), Body: createReadStream(file) },
      partSize: 32 * 1024 * 1024,
      queueSize: 4,
    }).done();
  }

  async size(key: string): Promise<number | null> {
    try {
      const head = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return head.ContentLength ?? 0;
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      if (status === 404) return null;
      throw error;
    }
  }

  async copy(fromKey: string, toKey: string, meta: ObjectMeta): Promise<void> {
    await this.client.send(
      new CopyObjectCommand({
        ...this.headers(toKey, meta),
        CopySource: `${this.bucket}/${fromKey.split('/').map(encodeURIComponent).join('/')}`,
        MetadataDirective: 'REPLACE',
      }),
    );
  }

  async read(key: string): Promise<Readable> {
    const object = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    if (!object.Body) throw new Error(`${key} has no content`);
    return object.Body as Readable;
  }

  locate(key: string, ttlSec: number): Promise<string> {
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: key }), { expiresIn: ttlSec });
  }

  async list(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token }),
      );
      for (const object of page.Contents ?? []) if (object.Key) keys.push(object.Key);
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return keys;
  }

  async delete(keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += 1000) {
      const batch = keys.slice(i, i + 1000);
      const result = await this.client.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
        }),
      );
      const failed = result.Errors ?? [];
      if (failed.length > 0) {
        throw new Error(`could not delete ${failed.length} objects, first: ${failed[0]?.Key} (${failed[0]?.Message})`);
      }
    }
  }
}

/** Writes the same key layout into a folder. Used by `--out`, by the emulators and by tests. */
export class LocalStore implements MediaStore {
  readonly label: string;

  constructor(private readonly root: string) {
    this.label = `folder ${root}`;
  }

  private path(key: string): string {
    const target = path.resolve(this.root, key);
    if (!target.startsWith(path.resolve(this.root) + path.sep)) throw new Error(`key escapes the store: ${key}`);
    return target;
  }

  async put(key: string, file: string): Promise<void> {
    const target = this.path(key);
    await mkdir(path.dirname(target), { recursive: true });
    await cp(file, target);
  }

  async size(key: string): Promise<number | null> {
    const info = await stat(this.path(key)).catch(() => null);
    return info?.isFile() ? info.size : null;
  }

  async copy(fromKey: string, toKey: string): Promise<void> {
    await this.put(toKey, this.path(fromKey));
  }

  async read(key: string): Promise<Readable> {
    return createReadStream(this.path(key));
  }

  async locate(key: string): Promise<string> {
    return this.path(key);
  }

  async list(prefix: string): Promise<string[]> {
    const files = await listFiles(this.root);
    return files.filter((key) => key.startsWith(prefix));
  }

  async delete(keys: string[]): Promise<void> {
    await Promise.all(keys.map((key) => rm(this.path(key), { force: true })));
  }
}

/** Saves an object to a local file. */
export async function download(store: MediaStore, key: string, file: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await pipeline(await store.read(key), createWriteStream(file));
}

/** Every file under `dir`, as forward-slash paths relative to it. */
export async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    },
  );
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort();
}

/** Runs `task` over `items` with a fixed number in flight. Stops at the first failure. */
export async function mapConcurrent<T>(items: readonly T[], limit: number, task: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await task(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

const MASTER = 'master.m3u8';

/**
 * Uploads everything made for viewing one item. A video's master playlist goes
 * last, so it only becomes playable once everything it points to is in place.
 */
export async function uploadViewFiles(options: {
  store: MediaStore;
  workDir: string;
  libraryId: string;
  itemId: string;
  onProgress?: (done: number, total: number) => void;
}): Promise<number> {
  const prefix = viewPrefix(options.libraryId, options.itemId);
  const files = await listFiles(options.workDir);
  const rest = files.filter((file) => file !== MASTER);

  let done = 0;
  const upload = async (file: string) => {
    const cacheControl = file.includes('/') ? IMMUTABLE_CACHE : file === MASTER ? SHORT_CACHE : PICTURE_CACHE;
    await options.store.put(prefix + file, path.join(options.workDir, file), { cacheControl });
    options.onProgress?.(++done, files.length);
  };

  await mapConcurrent(rest, 12, upload);
  if (files.includes(MASTER)) await upload(MASTER);
  return files.length;
}

/** After a video is encoded again, removes segments that the new master playlist no longer refers to. */
export async function removeStaleObjects(store: MediaStore, libraryId: string, itemId: string, revision: string): Promise<number> {
  const prefix = viewPrefix(libraryId, itemId);
  const stale = (await store.list(prefix)).filter((key) => {
    const relative = key.slice(prefix.length);
    return relative.includes('/') && !relative.startsWith(`${revision}/`);
  });
  if (stale.length > 0) await store.delete(stale);
  return stale.length;
}

/** Removes an item's viewing copies and its originals. */
export async function removeItemObjects(store: MediaStore, libraryId: string, itemId: string): Promise<number> {
  const keys = [
    ...(await store.list(viewPrefix(libraryId, itemId))),
    ...(await store.list(originalPrefix(libraryId, itemId))),
  ];
  if (keys.length > 0) await store.delete(keys);
  return keys.length;
}
