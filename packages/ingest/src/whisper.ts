import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run, type Transcriber } from '@replay/pipeline';

/** The model whisper.cpp is given. Small is the best that keeps pace with a long tape on a laptop. */
export const WHISPER_MODEL = 'ggml-small.bin';
export const WHISPER_MODEL_URL = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${WHISPER_MODEL}`;

const command = () => process.env.REPLAY_WHISPER || 'whisper-cli';
const modelFile = () => process.env.REPLAY_WHISPER_MODEL || path.join(os.homedir(), '.cache', 'replay', 'models', WHISPER_MODEL);

interface WhisperJson {
  result?: { language?: string };
  transcription?: Array<{ offsets?: { from: number; to: number }; text?: string }>;
}

/**
 * Transcripts with whisper.cpp, on this Mac only. Null unless both the program
 * (`brew install whisper-cpp`) and its model are there, in which case videos
 * are left without a transcript and nothing is recorded, so they get one once
 * it is installed.
 */
export function whisperTranscriber(): Transcriber | null {
  const probe = spawnSync(command(), ['--help'], { stdio: 'ignore' });
  if (probe.error || !existsSync(modelFile())) return null;
  return {
    version: `whisper-${path.basename(modelFile(), '.bin').replace(/^ggml-/, '')}.r1`,
    async transcribe(wav) {
      const out = path.join(path.dirname(wav), 'transcript');
      await run(command(), ['-m', modelFile(), '-f', wav, '-l', 'auto', '-oj', '-of', out, '-np', '-t', String(Math.min(8, os.availableParallelism()))]);
      const json = JSON.parse(await readFile(`${out}.json`, 'utf8')) as WhisperJson;
      await rm(`${out}.json`, { force: true });
      const segments = (json.transcription ?? [])
        .map((s) => ({ start: (s.offsets?.from ?? 0) / 1000, end: (s.offsets?.to ?? 0) / 1000, text: (s.text ?? '').trim() }))
        // Whisper fills silence with these.
        .filter((s) => s.text && !/^\[(BLANK_AUDIO|MUSIC|NOISE|SILENCE)\]$|^\((music|silence)\)$/i.test(s.text));
      return { language: json.result?.language ?? null, text: segments.map((s) => s.text).join(' '), segments };
    },
  };
}
