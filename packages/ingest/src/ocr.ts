import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run, type StampReader } from '@replay/pipeline';

const VERSION = 'vision-ocr.r1';

/** Prints the text Apple's Vision finds in each image named, a blank line between images. */
const SOURCE = `
import Foundation
import ImageIO
import Vision

for file in CommandLine.arguments.dropFirst() {
  defer { print("") }
  guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: file) as CFURL, nil),
        let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { continue }
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  // A date stamp is not a sentence; correcting it as one turns "JUL 4" into words.
  request.usesLanguageCorrection = false
  try? VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
  for observation in request.results ?? [] {
    if let text = observation.topCandidates(1).first?.string { print(text) }
  }
}
`;

const binary = () => path.join(os.homedir(), '.cache', 'replay', 'bin', `replay-ocr-${VERSION}`);

/**
 * Reads date stamps with the text recognition built into macOS. Null on
 * anything else, or without the Swift compiler (`xcode-select --install`),
 * in which case chapters are found without their dates.
 */
export function macStampReader(): StampReader | null {
  if (process.platform !== 'darwin') return null;
  if (!existsSync(binary()) && spawnSync('swiftc', ['--version'], { stdio: 'ignore' }).error) return null;
  let built: Promise<string> | null = null;
  const build = () =>
    (built ??= (async () => {
      const target = binary();
      if (existsSync(target)) return target;
      await mkdir(path.dirname(target), { recursive: true });
      const source = `${target}.swift`;
      await writeFile(source, SOURCE);
      await run('swiftc', ['-O', source, '-o', target]);
      return target;
    })());
  return {
    version: VERSION,
    async read(jpeg) {
      const { stdout } = await run(await build(), [jpeg]);
      return stdout.trim();
    },
  };
}
