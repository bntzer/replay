import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { faceIdOf, faceKey, formatDuration, paths, screenKey, yearOfDate, type FaceDoc, type ItemDoc } from '@replay/shared';
import { cropFace, encodeJpeg, faceInBox, loadRgb, type Vision } from '@replay/vision';
import { boxIoU, nextCounter, readItemFaces, type Box } from './faces.ts';
import { framesAt, readStoredVideo, topRendition } from './frames.ts';
import { PeopleEditError, byPerson, cleanName, editFaces, finishEdit, personNamed, requirePerson, setCoverIfNone, type EditResult } from './people-edits.ts';
import { SCREEN_LONG_SIDE } from './photo.ts';
import { PICTURE_CACHE, download, type MediaStore } from './store.ts';

/** A drawn box this much over a face already marked is that face. */
const SAME_FACE_OVERLAP = 0.4;

export function cleanBox(value: unknown): Box {
  const ok =
    Array.isArray(value) &&
    value.length === 4 &&
    value.every((v) => typeof v === 'number' && Number.isFinite(v)) &&
    value[0] >= 0 &&
    value[1] >= 0 &&
    value[2] >= 0.01 &&
    value[3] >= 0.01 &&
    value[0] + value[2] <= 1.001 &&
    value[1] + value[3] <= 1.001;
  if (!ok) throw new PeopleEditError('invalid-argument', 'Draw a box around the face.');
  return value as Box;
}

const WHOLE_FRAME: Box = [0, 0, 1, 1];

/**
 * Adds a face a person drew around someone the detector missed, and says who
 * it is. When there is a face to see in the box it is recognised like any
 * other; when there is none, such as the back of a head, the face only says
 * who is in the photo and never shapes who the person looks like.
 *
 * In a video it is marked at a moment, `sec`: in the box if one is drawn, or
 * else the largest face in the frame then, or else the frame itself.
 */
export async function drawFace(
  deps: { db: Firestore; store: MediaStore; vision: Vision; tmpDir?: string },
  libraryId: string,
  uid: string,
  input: { itemId: string; box?: unknown; sec?: unknown; personId?: string; name?: unknown },
): Promise<EditResult & { faceId: string; personId: string; recognisable: boolean }> {
  const { db, store, vision } = deps;
  const item = (await db.doc(paths.item(libraryId, input.itemId)).get()).data() as ItemDoc | undefined;
  if (!item) throw new PeopleEditError('not-found', 'That item is no longer in the library.');
  const video = item.kind === 'video';
  let sec: number | null = null;
  if (video) {
    if (typeof input.sec !== 'number' || !Number.isFinite(input.sec) || input.sec < 0 || input.sec > (item.durationSec ?? 0)) {
      throw new PeopleEditError('invalid-argument', 'Say when in the video they are.');
    }
    sec = Math.round(input.sec * 10) / 10;
  }
  const drawn = video && input.box === undefined ? null : cleanBox(input.box);
  const label = input.personId ? (await requirePerson(db, libraryId, input.personId)).name : cleanName(input.name);

  const workDir = await mkdtemp(path.join(deps.tmpDir ?? os.tmpdir(), `replay-draw-${input.itemId}-`));
  try {
    let pictureFile = path.join(workDir, 'screen.jpg');
    if (sec === null) await download(store, screenKey(libraryId, input.itemId), pictureFile);
    else {
      const frame = await (async () => {
        const best = topRendition((await readStoredVideo(store, libraryId, input.itemId)).renditions);
        return best ? (await framesAt(store, libraryId, input.itemId, best.uri, [sec], path.join(workDir, 'frame')))[0] : undefined;
      })().catch(() => undefined);
      if (!frame) throw new PeopleEditError('failed-precondition', 'That moment of the video could not be read.');
      pictureFile = frame.file;
    }
    const image = await loadRgb(pictureFile, SCREEN_LONG_SIDE);
    const found = await faceInBox(vision, image, drawn ?? WHOLE_FRAME);
    const box = found?.box ?? drawn ?? WHOLE_FRAME;

    const faceId = await db.runTransaction(async (transaction) => {
      const stored = await readItemFaces(db, transaction, libraryId, input.itemId);
      // In a video a face elsewhere in the frame may be someone at another time.
      if (!video && stored.some(({ face }) => !face.ignored && boxIoU(face.box, box) > SAME_FACE_OVERLAP)) {
        throw new PeopleEditError('failed-precondition', 'That face is already marked. Tap it to say who it is.');
      }
      const id = faceIdOf(input.itemId, nextCounter(stored.map((s) => s.id)));
      const face: FaceDoc<FieldValue, FirebaseFirestore.VectorValue> = {
        itemId: input.itemId,
        kind: item.kind,
        box,
        landmarks: found?.landmarks ?? [],
        embedding: found ? FieldValue.vector(Array.from(found.embedding)) : null,
        score: 1,
        sharpness: found?.sharpness ?? 0,
        size: Math.round(box[2] * image.width),
        frameSec: sec,
        seenAt: sec === null ? [] : [sec],
        takenAt: item.takenAt,
        year: yearOfDate(item),
        personId: null,
        assignedBy: null,
        assignedByUid: null,
        distance: null,
        rejected: [],
        assigned: false,
        clusterable: found?.clusterable ?? false,
        source: 'drawn',
        ignored: false,
        updatedAt: FieldValue.serverTimestamp(),
      };
      transaction.create(db.doc(paths.face(libraryId, id)), face);
      return id;
    });

    const picture = path.join(workDir, 'face.jpg');
    await writeFile(picture, await encodeJpeg(await cropFace(image, box), 82));
    await store.put(faceKey(libraryId, faceId), picture, { cacheControl: PICTURE_CACHE, contentType: 'image/jpeg' });

    const personId = input.personId ?? (await personNamed(db, libraryId, label, uid)).personId;
    const faces = await editFaces(db, libraryId, new Map([[faceId, byPerson(personId, uid)]]));
    await setCoverIfNone(db, libraryId, personId, faceId);
    const where = sec === null ? 'in a photo' : `in a video at ${formatDuration(sec)}`;
    const result = await finishEdit(db, libraryId, 'drawFace', uid, `Marked ${label || 'an unnamed person'} ${where}`, faces, { drawn: faceId });
    return { ...result, faceId, personId, recognisable: found !== null };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
