import { makeDate, type TakenDate } from '@replay/shared';
import { ffmpegPath, ffprobePath, run } from './exec.ts';

export interface SourceInfo {
  durationSec: number;
  /** Stored frame size, before pixel-aspect correction and rotation. */
  codedWidth: number;
  codedHeight: number;
  /** Size as it should appear on screen, in square pixels. */
  displayWidth: number;
  displayHeight: number;
  rotation: 0 | 90 | 180 | 270;
  fps: number | null;
  /** True or false when the container says so, null when it does not. */
  interlaced: boolean | null;
  hdr: boolean;
  hasAudio: boolean;
  /** Recording time from container metadata, as local wall-clock time. */
  metadataDate: TakenDate | null;
}

interface ProbeStream {
  codec_type?: string;
  width?: number;
  height?: number;
  sample_aspect_ratio?: string;
  field_order?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  color_transfer?: string;
  duration?: string;
  disposition?: { attached_pic?: number };
  tags?: Record<string, string>;
  side_data_list?: Array<{ rotation?: number }>;
}

export interface ProbeOutput {
  streams?: ProbeStream[];
  format?: { duration?: string; tags?: Record<string, string> };
}

/** Frame sizes that analog and DV captures use for a 4:3 picture stored with non-square pixels. */
const SD_CAPTURE_SIZES = new Set(['720x480', '720x486', '704x480', '720x576', '704x576', '352x480', '352x576']);

function parseRatio(value: string | undefined): number | null {
  if (!value) return null;
  const [num, den] = value.split(/[:/]/).map(Number);
  if (!num || !den || !Number.isFinite(num / den)) return null;
  return num / den;
}

function normalizeRotation(degrees: number): 0 | 90 | 180 | 270 {
  const turns = ((Math.round(degrees / 90) % 4) + 4) % 4;
  return (turns * 90) as 0 | 90 | 180 | 270;
}

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

function tag(tags: Record<string, string> | undefined, name: string): string | undefined {
  if (!tags) return undefined;
  const key = Object.keys(tags).find((candidate) => candidate.toLowerCase() === name);
  return key ? tags[key] : undefined;
}

/**
 * Apple's `creationdate` tag carries the local time with its UTC offset, so its
 * wall-clock digits are used as written. The generic `creation_time` tag is UTC
 * and is shifted to this machine's timezone, the best available guess.
 */
export function metadataDate(tags: Record<string, string> | undefined): TakenDate | null {
  const apple = tag(tags, 'com.apple.quicktime.creationdate');
  const appleMatch = apple ? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(apple) : null;
  if (appleMatch) {
    const [year, month, day, hour, minute, second] = appleMatch.slice(1).map(Number) as [
      number, number, number, number, number, number,
    ];
    if (year >= 1980) return makeDate(year, month, day, { hour, minute, second });
  }

  const generic = tag(tags, 'creation_time');
  const date = generic ? new Date(generic) : null;
  // 1904 and 1970 are the "unset" values of the QuickTime and Unix epochs.
  if (!date || Number.isNaN(date.getTime()) || date.getUTCFullYear() < 1980) return null;
  return makeDate(date.getFullYear(), date.getMonth() + 1, date.getDate(), {
    hour: date.getHours(),
    minute: date.getMinutes(),
    second: date.getSeconds(),
  });
}

/** Display aspect ratio forced from the command line, for example `4:3`. */
export function parseAspect(value: string): number {
  const ratio = parseRatio(value);
  if (!ratio || ratio < 0.2 || ratio > 5) throw new Error(`Invalid aspect ratio "${value}". Use a form like 4:3 or 16:9.`);
  return ratio;
}

export function parseProbe(output: ProbeOutput, options: { aspect?: number } = {}): SourceInfo {
  const streams = output.streams ?? [];
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  if (!video?.width || !video.height) throw new Error('no video stream found');

  const durationSec = Number(output.format?.duration ?? video.duration);
  if (!Number.isFinite(durationSec) || durationSec <= 0) throw new Error('could not determine the duration');

  let pixelAspect = parseRatio(video.sample_aspect_ratio) ?? 1;
  if (options.aspect) {
    pixelAspect = (options.aspect * video.height) / video.width;
  } else if (pixelAspect === 1 && SD_CAPTURE_SIZES.has(`${video.width}x${video.height}`)) {
    // Captures are often saved without the pixel shape. These frame sizes are 4:3 in practice.
    pixelAspect = ((4 / 3) * video.height) / video.width;
  }

  const rotationValue =
    video.side_data_list?.find((entry) => typeof entry.rotation === 'number')?.rotation ??
    Number(tag(video.tags, 'rotate') ?? 0);
  const rotation = normalizeRotation(Number.isFinite(rotationValue) ? rotationValue : 0);

  const squareWidth = even(video.width * pixelAspect);
  const squareHeight = even(video.height);
  const sideways = rotation === 90 || rotation === 270;

  const fps = parseRatio(video.avg_frame_rate) ?? parseRatio(video.r_frame_rate);
  const fieldOrder = video.field_order;
  const interlaced =
    fieldOrder === 'progressive' ? false : fieldOrder && ['tt', 'bb', 'tb', 'bt'].includes(fieldOrder) ? true : null;

  return {
    durationSec,
    codedWidth: video.width,
    codedHeight: video.height,
    displayWidth: sideways ? squareHeight : squareWidth,
    displayHeight: sideways ? squareWidth : squareHeight,
    rotation,
    fps: fps && fps > 0 && fps < 1000 ? fps : null,
    interlaced,
    hdr: video.color_transfer === 'arib-std-b67' || video.color_transfer === 'smpte2084',
    hasAudio: streams.some((s) => s.codec_type === 'audio'),
    metadataDate: metadataDate(output.format?.tags) ?? metadataDate(video.tags),
  };
}

export async function probeFile(file: string, options: { aspect?: number } = {}): Promise<SourceInfo> {
  const { stdout } = await run(ffprobePath(), [
    '-v', 'error',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    file,
  ]);
  return parseProbe(JSON.parse(stdout) as ProbeOutput, options);
}

/**
 * Looks at the picture itself for interlacing, because many tape captures are
 * saved with no field order or wrongly flagged as progressive.
 */
export async function detectInterlacing(file: string, durationSec: number): Promise<boolean> {
  const start = Math.max(0, Math.min(durationSec * 0.3, durationSec - 30));
  const { stderr } = await run(ffmpegPath(), [
    '-hide_banner', '-nostdin',
    '-ss', start.toFixed(2),
    '-i', file,
    '-map', '0:v:0',
    '-frames:v', '600',
    '-vf', 'idet',
    '-an', '-f', 'null', '-',
  ]);
  return parseIdet(stderr);
}

export function parseIdet(log: string): boolean {
  // ffmpeg can report the filter more than once, with an all-zero line first, so add them up.
  let topFirst = 0;
  let bottomFirst = 0;
  let progressive = 0;
  for (const match of log.matchAll(/Multi frame detection:\s*TFF:\s*(\d+)\s*BFF:\s*(\d+)\s*Progressive:\s*(\d+)/g)) {
    topFirst += Number(match[1]);
    bottomFirst += Number(match[2]);
    progressive += Number(match[3]);
  }
  const interlaced = topFirst + bottomFirst;
  if (interlaced === 0) return false;
  // Real interlacing keeps one field order throughout. Fine detail in progressive
  // video can look combed, but then the apparent order flips back and forth.
  const consistent = Math.max(topFirst, bottomFirst) / interlaced >= 0.8;
  return consistent && interlaced / (interlaced + progressive) >= 0.25;
}
