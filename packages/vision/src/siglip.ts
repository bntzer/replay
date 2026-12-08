import { readFile } from 'node:fs/promises';
import type { InferenceSession } from 'onnxruntime-node';
import { resizeRgb, type RgbImage } from './image.ts';
import { normalize } from './sface.ts';
import { loadOrt } from './session.ts';

export const IMAGE_EMBEDDING_DIM = 768;
const IMAGE_SIZE = 224;
/** SigLIP reads text padded to exactly this many tokens, as it was trained. */
const TEXT_LENGTH = 64;
const PAD_ID = 1;
const EOS_ID = 1;

/**
 * SigLIP scores a picture against a caption as sigmoid(scale * cosine + bias),
 * which is a probability in its own right: unlike CLIP, no softmax over other
 * captions is needed. From google/siglip-base-patch16-224's weights.
 */
export const SIGLIP_LOGIT_SCALE = Math.exp(4.764997);
export const SIGLIP_LOGIT_BIAS = -12.932437;

export const siglipProbability = (cosine: number) => 1 / (1 + Math.exp(-(SIGLIP_LOGIT_SCALE * cosine + SIGLIP_LOGIT_BIAS)));

/** The cosine at which `siglipProbability` reaches `p`. */
export const siglipCosineFor = (p: number) => (Math.log(p / (1 - p)) - SIGLIP_LOGIT_BIAS) / SIGLIP_LOGIT_SCALE;

/** Picture embeddings, one per picture, each of unit length. Pictures are squashed to 224x224, as SigLIP expects. */
export async function embedImages(session: InferenceSession, images: readonly RgbImage[]): Promise<Float32Array[]> {
  if (images.length === 0) return [];
  const ort = await loadOrt();
  const plane = IMAGE_SIZE * IMAGE_SIZE;
  const input = new Float32Array(images.length * 3 * plane);
  for (const [n, image] of images.entries()) {
    const small = await resizeRgb(image, IMAGE_SIZE, IMAGE_SIZE, 'cubic');
    const base = n * 3 * plane;
    for (let i = 0; i < plane; i++) {
      // (v / 255 - 0.5) / 0.5
      input[base + i] = small.data[i * 3]! / 127.5 - 1;
      input[base + plane + i] = small.data[i * 3 + 1]! / 127.5 - 1;
      input[base + 2 * plane + i] = small.data[i * 3 + 2]! / 127.5 - 1;
    }
  }
  const outputs = await session.run({
    pixel_values: new ort.Tensor('float32', input, [images.length, 3, IMAGE_SIZE, IMAGE_SIZE]),
  });
  return split(outputs.pooler_output!.data as Float32Array, images.length);
}

function split(data: Float32Array, count: number): Float32Array[] {
  const dim = data.length / count;
  return Array.from({ length: count }, (_, n) => normalize(data.subarray(n * dim, (n + 1) * dim)));
}

type Tokenizer = InstanceType<typeof import('@huggingface/tokenizers').Tokenizer>;

/** SigLIP's text tokenizer (SentencePiece). Its settings are those of the model's tokenizer_config.json. */
export async function loadTokenizer(file: string): Promise<Tokenizer> {
  const { Tokenizer } = await import('@huggingface/tokenizers');
  const json = JSON.parse(await readFile(file, 'utf8')) as object;
  return new Tokenizer(json, {
    do_lower_case: true,
    model_max_length: TEXT_LENGTH,
    eos_token: '</s>',
    pad_token: '</s>',
    unk_token: '<unk>',
  });
}

/** As `SiglipTokenizer` prepares text: lower case, no punctuation, single spaces. */
export function canonicalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenize(tokenizer: Tokenizer, text: string): number[] {
  const ids = tokenizer.encode(canonicalizeText(text)).ids.slice();
  if (ids.length > TEXT_LENGTH) {
    ids.length = TEXT_LENGTH;
    ids[TEXT_LENGTH - 1] = EOS_ID;
  }
  while (ids.length < TEXT_LENGTH) ids.push(PAD_ID);
  return ids;
}

/** Text embeddings in the same space as `embedImages`, each of unit length. */
export async function embedTexts(session: InferenceSession, tokenizer: Tokenizer, texts: readonly string[]): Promise<Float32Array[]> {
  if (texts.length === 0) return [];
  const ort = await loadOrt();
  const ids = new BigInt64Array(texts.length * TEXT_LENGTH);
  for (const [n, text] of texts.entries()) {
    tokenize(tokenizer, text).forEach((id, i) => (ids[n * TEXT_LENGTH + i] = BigInt(id)));
  }
  const outputs = await session.run({ input_ids: new ort.Tensor('int64', ids, [texts.length, TEXT_LENGTH]) });
  return split(outputs.pooler_output!.data as Float32Array, texts.length);
}
