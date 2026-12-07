import { readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AUDIO_NAME } from './encode.ts';
import type { Rendition } from './ladder.ts';

export interface Segment {
  durationSec: number;
  uri: string;
}

export function parseMediaPlaylist(text: string): Segment[] {
  const segments: Segment[] = [];
  let duration: number | null = null;
  for (const line of text.split('\n').map((l) => l.trim())) {
    const match = /^#EXTINF:([\d.]+)/.exec(line);
    if (match) {
      duration = Number(match[1]);
    } else if (line && !line.startsWith('#') && duration !== null) {
      segments.push({ durationSec: duration, uri: line });
      duration = null;
    }
  }
  return segments;
}

export interface Bitrate {
  peakBps: number;
  averageBps: number;
}

/** Measures what was actually produced, since quality-based encoding lands well under its ceiling. */
export async function measureBitrate(variantDir: string): Promise<Bitrate> {
  const segments = parseMediaPlaylist(await readFile(path.join(variantDir, 'index.m3u8'), 'utf8'));
  if (segments.length === 0) throw new Error(`no segments in ${variantDir}`);

  let totalBits = 0;
  let totalSec = 0;
  let peakBps = 0;
  for (const segment of segments) {
    const bits = (await stat(path.join(variantDir, segment.uri))).size * 8;
    totalBits += bits;
    totalSec += segment.durationSec;
    // A very short final segment would give a meaningless peak.
    if (segment.durationSec >= 1) peakBps = Math.max(peakBps, bits / segment.durationSec);
  }
  const averageBps = totalBits / totalSec;
  return { peakBps: Math.ceil(Math.max(peakBps, averageBps)), averageBps: Math.ceil(averageBps) };
}

/** Builds the RFC 6381 codec string from the `avcC` box of an init segment. */
export function avcCodecString(initSegment: Buffer): string {
  const index = initSegment.indexOf('avcC', 0, 'latin1');
  if (index < 0 || index + 8 > initSegment.length) throw new Error('init segment has no avcC box');
  // avcC: version, profile, profile compatibility, level.
  return `avc1.${initSegment.subarray(index + 5, index + 8).toString('hex')}`;
}

/** ffmpeg names init segments `init_0.mp4`, `init_1.mp4`. Give every variant a plain `init.mp4`. */
export async function normalizeInitSegment(variantDir: string): Promise<string> {
  const files = await readdir(variantDir);
  const init = files.find((name) => /^init(_\d+)?\.mp4$/.test(name));
  if (!init) throw new Error(`no init segment in ${variantDir}`);
  const target = path.join(variantDir, 'init.mp4');
  if (init !== 'init.mp4') {
    await rename(path.join(variantDir, init), target);
    const playlistPath = path.join(variantDir, 'index.m3u8');
    const playlist = await readFile(playlistPath, 'utf8');
    await writeFile(playlistPath, playlist.replace(`URI="${init}"`, 'URI="init.mp4"'));
  }
  return target;
}

export interface VariantInfo {
  rendition: Rendition;
  codec: string;
  bitrate: Bitrate;
}

export interface MasterInput {
  /** Directory, relative to the master playlist, that holds the renditions. */
  revision: string;
  variants: VariantInfo[];
  audio: Bitrate | null;
  fps: number | null;
}

/** Players start on the first variant listed, so lead with the best one that loads quickly anywhere. */
export function orderVariants(variants: VariantInfo[]): VariantInfo[] {
  const sorted = [...variants].sort((a, b) => b.rendition.maxrateKbps - a.rendition.maxrateKbps);
  const first = sorted.find((v) => v.rendition.maxrateKbps <= 3500) ?? sorted[sorted.length - 1]!;
  return [first, ...sorted.filter((v) => v !== first)];
}

export function buildMasterPlaylist({ revision, variants, audio, fps }: MasterInput): string {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-INDEPENDENT-SEGMENTS'];
  if (audio) {
    lines.push(
      `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="${AUDIO_NAME}",NAME="Audio",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="2",URI="${revision}/${AUDIO_NAME}/index.m3u8"`,
    );
  }
  for (const { rendition, codec, bitrate } of orderVariants(variants)) {
    const attributes = [
      `BANDWIDTH=${bitrate.peakBps + (audio?.peakBps ?? 0)}`,
      `AVERAGE-BANDWIDTH=${bitrate.averageBps + (audio?.averageBps ?? 0)}`,
      `CODECS="${audio ? `${codec},mp4a.40.2` : codec}"`,
      `RESOLUTION=${rendition.width}x${rendition.height}`,
    ];
    if (fps) attributes.push(`FRAME-RATE=${fps.toFixed(3)}`);
    if (audio) attributes.push(`AUDIO="${AUDIO_NAME}"`);
    lines.push(`#EXT-X-STREAM-INF:${attributes.join(',')}`, `${revision}/${rendition.name}/index.m3u8`);
  }
  return `${lines.join('\n')}\n`;
}

/** Tidies ffmpeg's output and writes `master.m3u8` next to the revision directory. */
export async function finalizeHls(options: {
  workDir: string;
  revision: string;
  ladder: Rendition[];
  hasAudio: boolean;
  fps: number | null;
}): Promise<void> {
  const revisionDir = path.join(options.workDir, options.revision);
  const variants: VariantInfo[] = [];
  for (const rendition of options.ladder) {
    const dir = path.join(revisionDir, rendition.name);
    const init = await normalizeInitSegment(dir);
    variants.push({
      rendition,
      codec: avcCodecString(await readFile(init)),
      bitrate: await measureBitrate(dir),
    });
  }

  let audio: Bitrate | null = null;
  if (options.hasAudio) {
    const dir = path.join(revisionDir, AUDIO_NAME);
    await normalizeInitSegment(dir);
    audio = await measureBitrate(dir);
  }

  await writeFile(
    path.join(options.workDir, 'master.m3u8'),
    buildMasterPlaylist({ revision: options.revision, variants, audio, fps: options.fps }),
  );
}
