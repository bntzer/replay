export interface Rendition {
  /** Directory name and label, for example `480p`. */
  name: string;
  width: number;
  height: number;
  /** Quality target for libx264. */
  crf: number;
  /** Bitrate ceiling. Quiet scenes use far less. */
  maxrateKbps: number;
}

interface Tier {
  minShortSide: number;
  crf: number;
  maxrateKbps: number;
}

const TIERS: Tier[] = [
  { minShortSide: 1080, crf: 21, maxrateKbps: 6000 },
  { minShortSide: 720, crf: 21, maxrateKbps: 3500 },
  { minShortSide: 480, crf: 21, maxrateKbps: 2000 },
  { minShortSide: 360, crf: 22, maxrateKbps: 1000 },
  { minShortSide: 0, crf: 23, maxrateKbps: 500 },
];

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

/** Rung heights for a source, measured on the short side. Never larger than the source. */
export function rungsFor(shortSide: number): number[] {
  if (shortSide >= 1080) return [1080, 720, 480];
  if (shortSide >= 720) return [720, 480, 240];
  // Standard definition keeps its own size (480 for NTSC tape, 576 for PAL).
  return shortSide >= 360 ? [shortSide, 240] : [shortSide];
}

export function buildLadder(displayWidth: number, displayHeight: number, fps: number | null): Rendition[] {
  const shortSide = Math.min(displayWidth, displayHeight);
  const highFrameRate = (fps ?? 30) > 40 ? 1.4 : 1;

  return rungsFor(shortSide).map((rung) => {
    const scale = rung / shortSide;
    const tier = TIERS.find((candidate) => rung >= candidate.minShortSide)!;
    return {
      name: `${rung}p`,
      width: even(displayWidth * scale),
      height: even(displayHeight * scale),
      crf: tier.crf,
      maxrateKbps: Math.round(tier.maxrateKbps * highFrameRate),
    };
  });
}
