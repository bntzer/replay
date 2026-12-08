import { normalizeTag, type ItemFlag, type QualityFacts } from '@replay/shared';
import { DEFAULT_JUNK_THRESHOLD, JUNK_VOCABULARY, TAG_VOCABULARY, embedLabels, scoreLabels, tagsFor, type LabelSet } from './tags.ts';

/** Below this the picture has almost no fine detail at 512 pixels: out of focus or shaken. */
export const BLURRY_SHARPNESS = 20;

export interface Labels {
  tags: LabelSet;
  junk: LabelSet;
}

/** Embeds the tag and junk vocabularies with the text model. Done once per process. */
export async function loadLabels(embedTexts: (texts: readonly string[]) => Promise<Float32Array[]>): Promise<Labels> {
  const [tags, junk] = await Promise.all([embedLabels(embedTexts, TAG_VOCABULARY), embedLabels(embedTexts, JUNK_VOCABULARY)]);
  return { tags, junk };
}

export interface DerivedFacts {
  autoTags: string[];
  /** Flags this item earns on its own. Duplicates and dates are worked out across the library. */
  flags: ItemFlag[];
}

/**
 * What follows from an item's stored embedding and quality: its tags and its
 * junk flags. Needs no media, so a change of vocabulary or threshold is a
 * quick pass over stored results.
 */
export function deriveItem(
  labels: Labels,
  facts: {
    embedding: ArrayLike<number> | null;
    quality: QualityFacts | null;
    /** From the cloud model's caption, when there is one. */
    aiTags?: readonly string[];
    contentType?: string;
    kind: 'photo' | 'video';
    durationSec?: number;
  },
): DerivedFacts {
  const flags = new Set<ItemFlag>();
  const tags = new Set(facts.embedding ? tagsFor(labels.tags, facts.embedding) : []);
  for (const tag of facts.aiTags ?? []) {
    const junk = JUNK_VOCABULARY.find((d) => d.tag === normalizeTag(tag));
    if (junk) flags.add(junk.flag);
    else if (normalizeTag(tag)) tags.add(normalizeTag(tag));
  }
  const autoTags = [...tags].sort();
  if (facts.embedding) {
    for (const { tag, p } of scoreLabels(labels.junk, facts.embedding)) {
      const definition = JUNK_VOCABULARY.find((d) => d.tag === tag)!;
      // Phones save screenshots as PNG, so a PNG needs less convincing.
      const base = definition.threshold ?? DEFAULT_JUNK_THRESHOLD;
      const threshold = tag === 'screenshot' && facts.contentType === 'image/png' ? base / 3 : base;
      if (p >= threshold) flags.add(definition.flag);
    }
  }
  const q = facts.quality;
  if (q) {
    if (q.contrast < 8) flags.add('blank');
    else if (q.dark > 0.7 && q.brightness < 25) flags.add('dark');
    else if (facts.kind === 'photo' && q.sharpness < BLURRY_SHARPNESS) flags.add('blurry');
  }
  // A video of a second or two is nearly always the button pressed by mistake.
  if (facts.kind === 'video' && facts.durationSec !== undefined && facts.durationSec < 2) flags.add('accidental');
  return { autoTags, flags: [...flags].sort() };
}
