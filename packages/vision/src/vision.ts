import type { InferenceSession } from 'onnxruntime-node';
import type { RgbImage } from './image.ts';
import { MODELS, ensureModel, type ModelFetcher, type ModelName } from './models.ts';
import { embedFace, type FaceEmbedding } from './sface.ts';
import { openSession } from './session.ts';
import { embedImages, embedTexts, loadTokenizer } from './siglip.ts';
import { detectFaces, type DetectOptions, type DetectedFace } from './yunet.ts';
import type { Point } from './align.ts';

export interface VisionOptions {
  /** Where model files are kept. See `defaultModelDir`. */
  modelDir?: string;
  /** Reads model files from the media bucket, before trying their public source. */
  fetchModel?: ModelFetcher;
  /** onnxruntime threads per model. Defaults to its own choice (every core). */
  threads?: number;
}

type Tokenizer = Awaited<ReturnType<typeof loadTokenizer>>;

/**
 * The models behind the analysis, each opened the first time it is needed and
 * kept for the life of the process. One per process is enough.
 */
export class Vision {
  private readonly sessions = new Map<ModelName, Promise<InferenceSession>>();
  private tokenizer: Promise<Tokenizer> | null = null;

  constructor(private readonly options: VisionOptions = {}) {}

  private path(name: ModelName): Promise<string> {
    return ensureModel(MODELS[name], { dir: this.options.modelDir, fetch: this.options.fetchModel });
  }

  private session(name: ModelName): Promise<InferenceSession> {
    let session = this.sessions.get(name);
    if (!session) {
      session = this.path(name).then((file) => openSession(file, { threads: this.options.threads }));
      // A failed load is not kept, so the next call tries again.
      session.catch(() => this.sessions.delete(name));
      this.sessions.set(name, session);
    }
    return session;
  }

  async detectFaces(image: RgbImage, options?: DetectOptions): Promise<DetectedFace[]> {
    return detectFaces(await this.session('yunet'), image, options);
  }

  async embedFace(image: RgbImage, landmarks: readonly Point[]): Promise<FaceEmbedding> {
    return embedFace(await this.session('sface'), image, landmarks);
  }

  async embedImages(images: readonly RgbImage[]): Promise<Float32Array[]> {
    return embedImages(await this.session('siglipVision'), images);
  }

  async embedTexts(texts: readonly string[]): Promise<Float32Array[]> {
    this.tokenizer ??= this.path('siglipTokenizer').then(loadTokenizer);
    this.tokenizer.catch(() => (this.tokenizer = null));
    return embedTexts(await this.session('siglipText'), await this.tokenizer, texts);
  }

  /** Fetches and opens the given models now, rather than on first use. */
  async warm(names: readonly ModelName[]): Promise<void> {
    await Promise.all(names.map((name) => (name === 'siglipTokenizer' ? this.path(name) : this.session(name))));
  }

  async release(): Promise<void> {
    const sessions = [...this.sessions.values()];
    this.sessions.clear();
    for (const session of sessions) await (await session.catch(() => null))?.release();
  }
}
