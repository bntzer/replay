/**
 * Measures how well SFace tells this family apart, to set the thresholds in
 * `@replay/vision`'s `FACE_TUNING`.
 *
 *   pnpm --filter @replay/vision eval <folder>
 *
 * `<folder>` holds one folder per person, named for them, of photos in which
 * they are the largest face. Mix the eras: baby pictures, scans, video stills.
 * Prints how far apart faces of one person are and how close strangers come,
 * and the error rates at a range of thresholds.
 */
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { Vision, cosineDistance, loadRgb } from '../src/index.ts';

interface Sample {
  person: string;
  file: string;
  embedding: Float32Array;
}

const PHOTO = /\.(jpe?g|png|webp|tiff?)$/i;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
}

async function main(): Promise<void> {
  const root = process.argv[2];
  if (!root) throw new Error('Give the folder of people to measure.');
  const vision = new Vision();
  const samples: Sample[] = [];
  const people = (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory());
  for (const person of people) {
    const files = (await readdir(path.join(root, person.name))).filter((name) => PHOTO.test(name));
    for (const name of files) {
      const file = path.join(root, person.name, name);
      const image = await loadRgb(file, 2048);
      const faces = await vision.detectFaces(image);
      const largest = faces.sort((a, b) => b.width * b.height - a.width * a.height)[0];
      if (!largest) {
        console.log(`no face: ${file}`);
        continue;
      }
      samples.push({ person: person.name, file, embedding: (await vision.embedFace(image, largest.landmarks)).embedding });
    }
    console.log(`${person.name}: ${samples.filter((s) => s.person === person.name).length} faces`);
  }

  const same: number[] = [];
  const different: number[] = [];
  const closest: Array<{ d: number; a: Sample; b: Sample }> = [];
  for (let i = 0; i < samples.length; i++) {
    for (let j = i + 1; j < samples.length; j++) {
      const a = samples[i]!;
      const b = samples[j]!;
      const d = cosineDistance(a.embedding, b.embedding);
      if (a.person === b.person) same.push(d);
      else {
        different.push(d);
        closest.push({ d, a, b });
      }
    }
  }
  same.sort((a, b) => a - b);
  different.sort((a, b) => a - b);
  const f = (v: number) => v.toFixed(3);
  console.log(`\nsame person (${same.length} pairs): p50 ${f(percentile(same, 0.5))}  p90 ${f(percentile(same, 0.9))}  p99 ${f(percentile(same, 0.99))}`);
  console.log(`different people (${different.length} pairs): p1 ${f(percentile(different, 0.01))}  p10 ${f(percentile(different, 0.1))}  p50 ${f(percentile(different, 0.5))}`);
  console.log('\nthreshold  same-person pairs missed  stranger pairs let in');
  for (let t = 0.35; t <= 0.751; t += 0.05) {
    const missed = same.filter((d) => d >= t).length / (same.length || 1);
    const admitted = different.filter((d) => d < t).length / (different.length || 1);
    console.log(`  ${t.toFixed(2)}      ${(missed * 100).toFixed(1).padStart(5)}%                 ${(admitted * 100).toFixed(2).padStart(6)}%`);
  }
  console.log('\nclosest strangers:');
  for (const { d, a, b } of closest.sort((x, y) => x.d - y.d).slice(0, 10)) {
    console.log(`  ${f(d)}  ${a.person} (${path.basename(a.file)})  vs  ${b.person} (${path.basename(b.file)})`);
  }
  await vision.release();
}

await main();
