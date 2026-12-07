import { existsSync } from 'node:fs';
import path from 'node:path';
import type { R2Config } from '@replay/pipeline';

/** The repository root, where `.env` lives. */
export const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');

/** Loads `.env` from the repository root. Variables already set in the shell win. */
export function loadEnvFile(): void {
  const file = path.join(REPO_ROOT, '.env');
  if (existsSync(file)) process.loadEnvFile(file);

  // Let the service-account path in `.env` be relative to the repository.
  const credentials = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (credentials && !path.isAbsolute(credentials)) {
    process.env.GOOGLE_APPLICATION_CREDENTIALS = path.resolve(REPO_ROOT, credentials);
  }
}

function required(names: string[]): string[] {
  const missing = names.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    throw new Error(
      `Missing ${missing.join(', ')}. Copy .env.example to .env at the repository root and fill it in.`,
    );
  }
  return names.map((name) => process.env[name]!);
}

export function r2Config(): R2Config {
  const [accountId, accessKeyId, secretAccessKey, bucket] = required([
    'R2_ACCOUNT_ID',
    'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY',
    'R2_BUCKET',
  ]) as [string, string, string, string];
  return {
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    accessKeyId,
    secretAccessKey,
    bucket,
  };
}

export interface FirebaseConfig {
  projectId: string;
  /** True when pointed at the local emulators, which need no credentials. */
  emulator: boolean;
}

export function firebaseConfig(): FirebaseConfig {
  const emulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
  const [projectId] = required(
    emulator ? ['FIREBASE_PROJECT_ID'] : ['FIREBASE_PROJECT_ID', 'GOOGLE_APPLICATION_CREDENTIALS'],
  ) as [string];
  return { projectId, emulator };
}
