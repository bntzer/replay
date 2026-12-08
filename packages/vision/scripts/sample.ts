/**
 * Runs face detection and recognition over some photos and writes every face
 * it finds as a small JPEG, named for the photo, with a contact sheet of the
 * closest pairs of faces from different photos. For eyeballing what the
 * models make of a part of the library.
 *
 *   pnpm --filter @replay/vision exec tsx scripts/sample.ts <out-folder> <photo>...
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Vision, cosineDistance, cropRgb, encodeJpeg, loadRgb, measureQuality } from '../src/index.ts';

async function main(): Promise<void> {
  const [out, ...files] = process.argv.slice(2);
  if (!out || files.length === 0) throw new Error('Give an output folder and some photos.');
  await mkdir(out, { recursive: true });
  const vision = new Vision();
  const faces: Array<{ id: string; embedding: Float32Array }> = [];
  let photos = 0;
  let total = 0;
  const started = performance.now();
  for (const file of files) {
    let image;
    try {
      image = await loadRgb(file, 2048);
    } catch {
      continue;
    }
    photos++;
    const quality = await measureQuality(image);
    const found = await vision.detectFaces(image);
    const [scene] = await vision.embedImages([image]);
    void scene;
    for (const [n, face] of found.entries()) {
      const { embedding, sharpness } = await vision.embedFace(image, face.landmarks);
      const id = `${path.basename(file).replace(/\W+/g, '_')}-${n}`;
      faces.push({ id, embedding });
      const pad = face.width * 0.25;
      await writeFile(
        path.join(out, `${id}.jpg`),
        await encodeJpeg(cropRgb(image, face.x - pad, face.y - pad, face.width + 2 * pad, face.height + 2 * pad)),
      );
      total++;
      void sharpness;
    }
    console.log(`${path.basename(file)}: ${found.length} faces, sharpness ${quality.sharpness}, brightness ${quality.brightness}`);
  }
  const seconds = (performance.now() - started) / 1000;
  console.log(`\n${photos} photos, ${total} faces, ${((seconds * 1000) / photos).toFixed(0)} ms a photo`);

  const pairs: Array<{ d: number; a: string; b: string }> = [];
  for (let i = 0; i < faces.length; i++) {
    for (let j = i + 1; j < faces.length; j++) {
      if (faces[i]!.id.split('-')[0] === faces[j]!.id.split('-')[0]) continue;
      pairs.push({ d: cosineDistance(faces[i]!.embedding, faces[j]!.embedding), a: faces[i]!.id, b: faces[j]!.id });
    }
  }
  pairs.sort((x, y) => x.d - y.d);
  const lines = pairs.slice(0, 40).map((p) => `${p.d.toFixed(3)}  ${p.a}  ${p.b}`);
  await writeFile(path.join(out, 'closest.txt'), lines.join('\n') + '\n');
  console.log(`closest pairs written to ${path.join(out, 'closest.txt')}`);
  await vision.release();
}

await main();
