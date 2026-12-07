import { spawn } from 'node:child_process';
import path from 'node:path';

/**
 * The cloud processor brings its own ffmpeg and points these at it. On a Mac
 * the ones from Homebrew are found on the PATH.
 */
export const ffmpegPath = () => process.env.FFMPEG_PATH || 'ffmpeg';
export const ffprobePath = () => process.env.FFPROBE_PATH || 'ffprobe';

export interface RunResult {
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  /** Called with each line written to stdout while the process runs. */
  onStdoutLine?: (line: string) => void;
}

/** Runs a program without a shell and rejects with the tail of stderr on failure. */
export function run(command: string, args: string[], options: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let pendingLine = '';

    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (!options.onStdoutLine) {
        stdout += chunk;
        return;
      }
      const lines = (pendingLine + chunk).split('\n');
      pendingLine = lines.pop() ?? '';
      for (const line of lines) options.onStdoutLine(line);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      // Long encodes log a lot. Only the end is useful for an error message.
      stderr = (stderr + chunk).slice(-20_000);
    });

    child.on('error', (error: NodeJS.ErrnoException) => {
      reject(
        error.code === 'ENOENT'
          ? new Error(`${path.basename(command)} was not found. Install it with: brew install ffmpeg`)
          : error,
      );
    });
    child.on('close', (code, signal) => {
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }
      const tail = stderr.trim().split('\n').slice(-8).join('\n');
      reject(new Error(`${path.basename(command)} ${signal ? `was stopped by ${signal}` : `exited with code ${code}`}\n${tail}`));
    });
  });
}
