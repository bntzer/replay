import type { InferenceSession } from 'onnxruntime-node';

export type Ort = typeof import('onnxruntime-node');

let ortLoaded: Promise<Ort> | null = null;

/** onnxruntime, loaded on first use so that importing this package costs nothing. */
export function loadOrt(): Promise<Ort> {
  ortLoaded ??= import('onnxruntime-node').then((module) => ((module as { default?: Ort }).default ?? module) as Ort);
  return ortLoaded;
}

export async function openSession(file: string, options: { threads?: number } = {}): Promise<InferenceSession> {
  const ort = await loadOrt();
  return ort.InferenceSession.create(file, {
    graphOptimizationLevel: 'all',
    // Errors only: the converted models carry harmless warnings about their initialisers.
    logSeverityLevel: 3,
    ...(options.threads ? { intraOpNumThreads: options.threads } : {}),
  });
}
