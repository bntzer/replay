import type { ItemFlag } from '@replay/shared';
import { dot } from './sface.ts';
import { siglipProbability } from './siglip.ts';

export interface TagDefinition {
  tag: string;
  /** Captions the picture is compared with. The best match counts. */
  prompts: string[];
  /** Probability needed to apply the tag. */
  threshold?: number;
}

const photoOf = (...things: string[]) => things.map((thing) => `a photo of ${thing}`);

/**
 * What the analysis can say is in a picture. Zero-shot: adding a tag here
 * applies it across the library on the next `replay analyze --derive`, with
 * no models rerun. Names are what people see and search for.
 */
export const TAG_VOCABULARY: readonly TagDefinition[] = [
  // Places and scenery
  { tag: 'beach', prompts: photoOf('a beach', 'people on a sandy beach') },
  { tag: 'ocean', prompts: photoOf('the ocean', 'waves in the sea') },
  { tag: 'lake', prompts: photoOf('a lake', 'a dock on a lake') },
  { tag: 'pool', prompts: photoOf('a swimming pool', 'kids in a swimming pool') },
  { tag: 'snow', prompts: photoOf('snow', 'a snowy day') },
  { tag: 'mountains', prompts: photoOf('mountains', 'a mountain view') },
  { tag: 'forest', prompts: photoOf('a forest', 'trees in the woods') },
  { tag: 'park', prompts: photoOf('a park', 'a grassy park') },
  { tag: 'garden', prompts: photoOf('a garden', 'flowers in a garden') },
  { tag: 'desert', prompts: photoOf('a desert') },
  { tag: 'city', prompts: photoOf('a city street', 'a city skyline') },
  { tag: 'sunset', prompts: photoOf('a sunset', 'a sunrise') },
  { tag: 'night', prompts: photoOf('a scene at night') },
  { tag: 'waterfall', prompts: photoOf('a waterfall') },
  { tag: 'autumn', prompts: photoOf('autumn leaves', 'fall colors') },
  { tag: 'farm', prompts: photoOf('a farm', 'a barn') },
  { tag: 'backyard', prompts: photoOf('a backyard') },
  { tag: 'house', prompts: photoOf('the outside of a house') },
  { tag: 'kitchen', prompts: photoOf('a kitchen') },
  { tag: 'living room', prompts: photoOf('a living room') },
  { tag: 'church', prompts: photoOf('a church', 'inside a church') },
  { tag: 'school', prompts: photoOf('a school', 'a classroom') },
  { tag: 'museum', prompts: photoOf('a museum exhibit') },
  { tag: 'landmark', prompts: photoOf('a famous landmark', 'a monument') },
  { tag: 'zoo', prompts: photoOf('animals at a zoo') },
  { tag: 'aquarium', prompts: photoOf('an aquarium') },
  { tag: 'amusement park', prompts: photoOf('an amusement park', 'a roller coaster', 'a theme park') },
  { tag: 'playground', prompts: photoOf('a playground', 'a child on a swing', 'a child on a slide') },
  { tag: 'restaurant', prompts: photoOf('people eating at a restaurant') },
  { tag: 'airport', prompts: photoOf('an airport', 'an airplane') },
  // Occasions
  { tag: 'birthday', prompts: photoOf('a birthday cake with candles', 'a birthday party', 'blowing out birthday candles') },
  { tag: 'christmas', prompts: photoOf('a christmas tree', 'christmas morning', 'opening christmas presents') },
  { tag: 'halloween', prompts: photoOf('kids in halloween costumes', 'trick or treating', 'a carved pumpkin') },
  { tag: 'easter', prompts: photoOf('an easter egg hunt', 'easter baskets') },
  { tag: 'thanksgiving', prompts: photoOf('thanksgiving dinner', 'a roast turkey on a table') },
  { tag: 'fourth of july', prompts: photoOf('fourth of july', 'american flags at a parade') },
  { tag: 'fireworks', prompts: photoOf('fireworks') },
  { tag: 'wedding', prompts: photoOf('a wedding', 'a bride and groom') },
  { tag: 'graduation', prompts: photoOf('a graduation', 'a graduate in cap and gown') },
  { tag: 'baby shower', prompts: photoOf('a baby shower') },
  { tag: 'party', prompts: photoOf('a party', 'people celebrating') },
  { tag: 'presents', prompts: photoOf('wrapped presents', 'opening gifts') },
  { tag: 'santa', prompts: photoOf('santa claus', 'a child on santa claus lap') },
  { tag: 'dance recital', prompts: photoOf('a dance recital', 'girls in ballet costumes') },
  { tag: 'school play', prompts: photoOf('a school play on a stage') },
  { tag: 'concert', prompts: photoOf('a concert', 'a band on stage') },
  { tag: 'parade', prompts: photoOf('a parade') },
  { tag: 'fair', prompts: photoOf('a county fair', 'a carnival') },
  // Activities
  { tag: 'swimming', prompts: photoOf('people swimming') },
  { tag: 'camping', prompts: photoOf('camping', 'a tent at a campsite', 'a campfire') },
  { tag: 'hiking', prompts: photoOf('people hiking on a trail') },
  { tag: 'skiing', prompts: photoOf('skiing', 'people on a ski slope') },
  { tag: 'sledding', prompts: photoOf('kids sledding') },
  { tag: 'snowman', prompts: photoOf('a snowman') },
  { tag: 'ice skating', prompts: photoOf('ice skating') },
  { tag: 'boat', prompts: photoOf('a boat', 'people on a boat') },
  { tag: 'fishing', prompts: photoOf('fishing', 'holding a fish') },
  { tag: 'bike', prompts: photoOf('riding a bicycle') },
  { tag: 'road trip', prompts: photoOf('a road trip', 'kids in the back seat of a car') },
  { tag: 'soccer', prompts: photoOf('a soccer game', 'kids playing soccer') },
  { tag: 'baseball', prompts: photoOf('a baseball game', 'a child playing baseball') },
  { tag: 'basketball', prompts: photoOf('basketball') },
  { tag: 'football', prompts: photoOf('american football') },
  { tag: 'golf', prompts: photoOf('golf') },
  { tag: 'tennis', prompts: photoOf('tennis') },
  { tag: 'gymnastics', prompts: photoOf('gymnastics') },
  { tag: 'music', prompts: photoOf('playing a musical instrument', 'playing the piano', 'playing the guitar') },
  { tag: 'cooking', prompts: photoOf('cooking in a kitchen', 'baking cookies') },
  { tag: 'picnic', prompts: photoOf('a picnic') },
  { tag: 'barbecue', prompts: photoOf('a barbecue grill', 'a cookout') },
  { tag: 'sandcastle', prompts: photoOf('a sandcastle', 'kids digging in the sand') },
  { tag: 'bath', prompts: photoOf('a baby in a bath') },
  { tag: 'sleeping', prompts: photoOf('someone sleeping', 'a sleeping baby') },
  // People and animals
  { tag: 'baby', prompts: photoOf('a baby', 'a newborn baby') },
  { tag: 'toddler', prompts: photoOf('a toddler') },
  { tag: 'kids', prompts: photoOf('children playing', 'kids') },
  { tag: 'group photo', prompts: photoOf('a group photo of a family', 'a large group of people posing') },
  { tag: 'selfie', prompts: photoOf('a selfie') },
  { tag: 'portrait', prompts: photoOf('a portrait of a person') },
  { tag: 'dog', prompts: photoOf('a dog') },
  { tag: 'cat', prompts: photoOf('a cat') },
  { tag: 'horse', prompts: photoOf('a horse') },
  { tag: 'bird', prompts: photoOf('a bird') },
  // Things
  { tag: 'food', prompts: photoOf('a plate of food', 'a meal on a table') },
  { tag: 'cake', prompts: photoOf('a cake') },
  { tag: 'ice cream', prompts: photoOf('ice cream') },
  { tag: 'flowers', prompts: photoOf('flowers', 'a bouquet of flowers') },
  { tag: 'car', prompts: photoOf('a car') },
  { tag: 'train', prompts: photoOf('a train') },
  { tag: 'tractor', prompts: photoOf('a tractor') },
  { tag: 'costume', prompts: photoOf('a person in a costume') },
  { tag: 'uniform', prompts: photoOf('a sports team in uniforms') },
  { tag: 'trophy', prompts: photoOf('holding a trophy or a medal') },
  { tag: 'balloons', prompts: photoOf('balloons') },
  { tag: 'candles', prompts: photoOf('lit candles') },
  { tag: 'lights', prompts: photoOf('holiday lights') },
  { tag: 'flag', prompts: photoOf('a flag') },
];

/** Zero-shot checks for what makes a picture worth a second look in cleanup. */
export const JUNK_VOCABULARY: readonly (TagDefinition & { flag: ItemFlag })[] = [
  { tag: 'screenshot', flag: 'screenshot', prompts: ['a screenshot of a phone screen', 'a screenshot of a computer screen', 'a screenshot of a text message conversation'] },
  { tag: 'document', flag: 'document', prompts: ['a scanned document with text', 'a page of a printed document', 'a photo of a form', 'a whiteboard with writing'] },
  { tag: 'receipt', flag: 'receipt', prompts: ['a receipt', 'a photo of a store receipt'] },
  { tag: 'accidental', flag: 'accidental', prompts: ['an accidental photo of the inside of a pocket', 'a blurry accidental photo of the floor', 'a photo taken by accident of a finger over the lens'] },
];

/**
 * SigLIP's probabilities run low for one-concept captions. On a sample of the
 * family library, tags at 4% and up were right (a cake at 6%, a tennis court
 * at 6%, an aquarium at 4%) and below 2% they were mostly wrong.
 */
export const DEFAULT_TAG_THRESHOLD = 0.04;
/** Junk is only ever a suggestion to look, so it can be looser than tags. */
export const DEFAULT_JUNK_THRESHOLD = 0.06;

export interface LabelSet {
  definitions: readonly TagDefinition[];
  /** One embedding per prompt, in the order of the definitions' prompts. */
  embeddings: Float32Array[][];
}

/** Embeds every prompt of a vocabulary, once. */
export async function embedLabels(
  embedTexts: (texts: readonly string[]) => Promise<Float32Array[]>,
  definitions: readonly TagDefinition[],
): Promise<LabelSet> {
  const flat = await embedTexts(definitions.flatMap((d) => d.prompts));
  let next = 0;
  return { definitions, embeddings: definitions.map((d) => d.prompts.map(() => flat[next++]!)) };
}

/** Each definition's probability for a picture: the best of its prompts. */
export function scoreLabels(labels: LabelSet, picture: ArrayLike<number>): Array<{ tag: string; p: number }> {
  return labels.definitions.map((definition, i) => ({
    tag: definition.tag,
    p: Math.max(...labels.embeddings[i]!.map((label) => siglipProbability(dot(picture, label)))),
  }));
}

/** The tags that apply to a picture, likeliest first. */
export function tagsFor(labels: LabelSet, picture: ArrayLike<number>, threshold = DEFAULT_TAG_THRESHOLD): string[] {
  return scoreLabels(labels, picture)
    .filter(({ tag, p }) => p >= (labels.definitions.find((d) => d.tag === tag)?.threshold ?? threshold))
    .sort((a, b) => b.p - a.p)
    .map(({ tag }) => tag);
}
