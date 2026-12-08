import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export interface ModelFile {
  /** Name in the model folder, and under `models/` in the media bucket. */
  file: string;
  sha256: string;
  bytes: number;
  /** Where it is published. Missing for files made here, which only come from the bucket. */
  url?: string;
  license: string;
}

const SIGLIP = 'https://huggingface.co/Xenova/siglip-base-patch16-224/resolve/main';

/** Every model file the analysis uses. A checksum change here means a new version of the step that uses it. */
export const MODELS = {
  /** Made from OpenCV Zoo's face_detection_yunet_2023mar.onnx by `scripts/yunet_dynamic.py`. */
  yunet: {
    file: 'yunet-2023mar-dynamic.onnx',
    sha256: '16e0c0f15537773a5934a88f1a62a0305bf28bd5dc7c5dc3f7453f93b22aa2a6',
    bytes: 229_939,
    license: 'MIT',
  },
  sface: {
    file: 'sface-2021dec.onnx',
    sha256: '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79',
    bytes: 38_696_353,
    url: 'https://github.com/opencv/opencv_zoo/raw/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx',
    license: 'Apache-2.0',
  },
  siglipVision: {
    file: 'siglip-base-p16-224-vision.onnx',
    sha256: 'f89d41bac7f4d4b87e010a467d93f98689d708916ed22f5a07f96fdfa26f475f',
    bytes: 371_819_850,
    url: `${SIGLIP}/onnx/vision_model.onnx`,
    license: 'Apache-2.0',
  },
  /** Quantized: a quarter of the size, for the search function's cold start. */
  siglipText: {
    file: 'siglip-base-p16-224-text-q8.onnx',
    sha256: 'ad0329b1f35acc66d8953ff2559ce358da8eb0a7011794cf951523d63a4dbce2',
    bytes: 111_475_220,
    url: `${SIGLIP}/onnx/text_model_quantized.onnx`,
    license: 'Apache-2.0',
  },
  siglipTokenizer: {
    file: 'siglip-base-p16-224-tokenizer.json',
    sha256: '4a17c975210be5ab4c36b47d8dae4eefb866dbfb1e676e394aad85dc30a3ae08',
    bytes: 2_398_744,
    url: `${SIGLIP}/tokenizer.json`,
    license: 'Apache-2.0',
  },
} as const satisfies Record<string, ModelFile>;

export type ModelName = keyof typeof MODELS;

/** Reads `models/<file>` from the media bucket, or null when it is not there. */
export type ModelFetcher = (key: string) => Promise<Readable | null>;

export const modelKey = (model: ModelFile) => `models/${model.file}`;

/**
 * Where models are kept between runs: `REPLAY_MODEL_DIR`, or `/tmp` in Cloud
 * Functions (the only place they may write), or the user's cache folder.
 */
export function defaultModelDir(): string {
  if (process.env.REPLAY_MODEL_DIR) return process.env.REPLAY_MODEL_DIR;
  if (process.env.K_SERVICE || process.env.FUNCTION_TARGET) return path.join(os.tmpdir(), 'replay-models');
  return path.join(os.homedir(), '.cache', 'replay', 'models');
}

async function sha256Of(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

const pending = new Map<string, Promise<string>>();

/**
 * The path of a model file, fetched first if need be: from the bucket when a
 * fetcher is given, otherwise from where it is published. Every copy is
 * checked against its checksum before it is used. A file that has been checked
 * once is marked, so later runs only compare its size.
 */
export function ensureModel(model: ModelFile, options: { dir?: string; fetch?: ModelFetcher } = {}): Promise<string> {
  const dir = options.dir ?? defaultModelDir();
  const target = path.join(dir, model.file);
  let job = pending.get(target);
  if (!job) {
    job = fetchModel(model, dir, target, options.fetch).finally(() => pending.delete(target));
    pending.set(target, job);
  }
  return job;
}

async function fetchModel(model: ModelFile, dir: string, target: string, fetcher?: ModelFetcher): Promise<string> {
  const marker = `${target}.sha256`;
  const [info, marked] = await Promise.all([
    stat(target).catch(() => null),
    readFile(marker, 'utf8').catch(() => null),
  ]);
  if (info?.size === model.bytes && marked?.trim() === model.sha256) return target;
  if (info?.size === model.bytes && (await sha256Of(target)) === model.sha256) {
    await writeFile(marker, model.sha256);
    return target;
  }

  await mkdir(dir, { recursive: true });
  let body = fetcher ? await fetcher(modelKey(model)) : null;
  if (!body && model.url) {
    const response = await fetch(model.url);
    if (!response.ok || !response.body) throw new Error(`could not download ${model.file}: HTTP ${response.status}`);
    body = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream);
  }
  if (!body) throw new Error(`${model.file} is not in the bucket (${modelKey(model)}) and has no public source`);

  const partial = `${target}.${process.pid}.partial`;
  try {
    await pipeline(body, createWriteStream(partial));
    const digest = await sha256Of(partial);
    if (digest !== model.sha256) throw new Error(`${model.file} has sha256 ${digest}, expected ${model.sha256}`);
    await rename(partial, target);
    await writeFile(marker, model.sha256);
    return target;
  } finally {
    await rm(partial, { force: true });
  }
}
