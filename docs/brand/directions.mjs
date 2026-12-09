// The five brand directions. Everything a guide shows (colours, type, copy,
// component rules) is read from here, so the HTML and the image briefs can
// never drift apart.

/** @typedef {{ name: string, hex: string, role: string }} Swatch */

export const directions = [
  {
    slug: '01-ember',
    number: '01',
    name: 'Ember',
    kicker: 'Evolution of the current look',
    tagline: 'Every year, still playing.',
    adjectives: ['Warm', 'Patient', 'Cinematic'],
    scheme: 'dark',
    concept:
      'Ember keeps what already works about Replay: a warm, near-black room where the footage is the only light source, and a single amber accent that reads like the glow of a projector bulb. The serif wordmark is refined, the rewind-play mark is redrawn as one continuous stroke, and film grain is reserved for empty states so it never competes with real memories.',
    voice:
      'Speaks like a thoughtful archivist. Short sentences, present tense, no exclamation marks. Dates and people are named plainly: "Summer 1994 · Grandma Jo". Never "Wow!" or "Relive the magic".',
    voiceExamples: {
      say: ['Summer 1994 · Lake house', '12 people in this video', 'Nothing here yet. Add a tape.'],
      avoid: ['Relive the magic!', 'Your memories, reimagined', 'Oops! Something went wrong'],
    },
    timings: [
      ['Tile crossfade', '220 ms', 'ease-out'],
      ['Sheet present', '320 ms', 'ease-in-out'],
      ['Scrubber fill', 'live', 'linear'],
      ['Play button pulse', '600 ms, once', 'ease-in-out'],
    ],
    fonts: {
      display: { family: 'Fraunces', import: 'Fraunces:opsz,wght@9..144,400;9..144,500;9..144,600', role: 'Display and wordmark', fallback: 'Georgia, serif' },
      body: { family: 'Inter', import: 'Inter:wght@400;500;600', role: 'Interface and body copy', fallback: 'system-ui, sans-serif' },
      mono: { family: 'JetBrains Mono', import: 'JetBrains+Mono:wght@400;500', role: 'Timestamps and durations', fallback: 'ui-monospace, monospace' },
    },
    wordmark: { text: 'Replay', weight: 500, tracking: '-0.02em', transform: 'none', onDark: '#fbbf24', onLight: '#b45309', opticalNote: 'Fraunces at opsz 144, weight 500. The "R" leg is the only flourish; keep "SOFT" axis at 0.' },
    colors: {
      background: { name: 'Warm black', hex: '#0c0a09', role: 'App background' },
      surface: { name: 'Charcoal', hex: '#1c1917', role: 'Cards, sheets, bars' },
      field: { name: 'Ash', hex: '#292524', role: 'Inputs, quiet buttons, chips' },
      accent: { name: 'Amber', hex: '#fbbf24', role: 'Primary action, wordmark, selection' },
      accentDeep: { name: 'Burnt amber', hex: '#d97706', role: 'Pressed states, scrubber fill' },
      text: { name: 'Bone', hex: '#fafaf9', role: 'Primary text' },
      muted: { name: 'Smoke', hex: '#a8a29e', role: 'Secondary text, captions' },
      danger: { name: 'Rose', hex: '#fca5a5', role: 'Errors, destructive' },
    },
    icon: {
      concept: 'The rewind arrow and the play triangle drawn as one continuous amber stroke on warm black. Optically corrected: the arrowhead is heavier than the arc so it reads at 29 pt.',
      donts: ['Do not add a gradient to the stroke', 'Do not fill the circle', 'Do not place on pure #000000'],
    },
    ux: {
      radius: '10px',
      tileRadius: '6px',
      border: 'none',
      shadow: 'none',
      rules: [
        'Thumbnails are never recoloured; the UI stays dark so footage looks lit.',
        'One accent per screen. If a selection bar is up, buttons go quiet.',
        'Year rail uses Fraunces numerals at 13 pt, muted until active.',
        'Film grain (4% opacity) only on empty and loading states.',
        'Transitions: 220 ms ease-out crossfade; no spring physics.',
      ],
    },
    imagery:
      'Footage is shown as it was shot, including 4:3 pillarboxing. Deinterlaced frames are not sharpened. Thumbnails get a 6 px radius and a 1 px inner shadow at 20% black so bright frames do not bleed into the background.',
    motion: 'Crossfade between tiles at 220 ms. The scrubber fills in burnt amber. The play button pulses once on first open, then never again.',
    moodPrompt:
      'warm near-black room lit by a single amber projector bulb, dust in the beam, a stack of VHS tapes and 4x3 photo prints, Palatino-like serif letters, film grain, quiet and patient, editorial brand moodboard collage',
  },
  {
    slug: '02-kodachrome',
    number: '02',
    name: 'Kodachrome',
    kicker: 'Analog nostalgia, on paper',
    tagline: 'Rewind, labelled.',
    adjectives: ['Playful', 'Tactile', 'Dated (on purpose)'],
    scheme: 'light',
    concept:
      'Kodachrome treats the archive like a shoebox of labelled tapes and slide carousels. Cream paper instead of a dark room, a red-mustard-cyan trio pulled from 1970s film packaging, and a camcorder on-screen-display mono for every date and duration. Chips look like sticker labels. Tiles have thin ink borders like prints on an album page.',
    voice:
      'Sounds like a handwritten label on a tape spine. Lowercase where allowed, short and specific: "xmas 1998 · tape 3". Dates are always visible; a memory without a date is the exception, not the default.',
    voiceExamples: {
      say: ['xmas 1998 · tape 3', 'JUL 4 1996 00:12:41', 'no date. label it?'],
      avoid: ['Your cherished moments', 'AI-powered memories', 'Something went wrong'],
    },
    timings: [
      ['Tile change', '0 ms', 'hard cut'],
      ['Sheet present', '0 ms', 'hard cut'],
      ['Paused play mark', '1 Hz blink', 'step'],
      ['Chip press', '0 ms', 'invert colours'],
    ],
    fonts: {
      display: { family: 'Barlow Condensed', import: 'Barlow+Condensed:wght@500;600;700', role: 'Headlines and wordmark', fallback: 'Impact, sans-serif' },
      body: { family: 'Barlow', import: 'Barlow:wght@400;500;600', role: 'Interface and body copy', fallback: 'system-ui, sans-serif' },
      mono: { family: 'Space Mono', import: 'Space+Mono:wght@400;700', role: 'Camcorder OSD: dates, durations, counters', fallback: 'ui-monospace, monospace' },
    },
    wordmark: { text: 'REPLAY', weight: 700, tracking: '0.04em', transform: 'uppercase', onDark: '#e0a526', onLight: '#c8321e', opticalNote: 'Barlow Condensed 700, all caps, set in Kodachrome red inside a mustard label with a 2 px ink border.' },
    colors: {
      background: { name: 'Cream paper', hex: '#f4ecd8', role: 'App background' },
      surface: { name: 'Album page', hex: '#fbf6e9', role: 'Cards, sheets' },
      field: { name: 'Mustard', hex: '#e0a526', role: 'Chips, labels, quiet buttons' },
      accent: { name: 'Kodachrome red', hex: '#c8321e', role: 'Primary action, wordmark, selection' },
      accentDeep: { name: 'Faded cyan', hex: '#5fa8b5', role: 'Secondary accent, links, video badge' },
      text: { name: 'Ink', hex: '#1f1a17', role: 'Primary text and borders' },
      muted: { name: 'Pencil', hex: '#6a5f54', role: 'Secondary text' },
      danger: { name: 'Darkroom red', hex: '#b3261e', role: 'Errors, destructive' },
    },
    icon: {
      concept: 'A cassette window: rounded rectangle with two reel circles, a red play triangle between them, on a mustard sticker with an ink border. The tape, not the film reel, because Replay is about home video.',
      donts: ['Do not render the reels with realistic tape', 'Do not drop the ink border', 'Do not use red on cream without the mustard label behind it'],
    },
    ux: {
      radius: '6px',
      tileRadius: '4px',
      border: '1.5px solid #1f1a17',
      shadow: '2px 2px 0 #1f1a17',
      rules: [
        'Every tile shows its date in Space Mono, bottom left, like a camcorder OSD.',
        'Chips are stickers: mustard fill, ink border, slight 1 degree rotation on the active one.',
        'Year rail is a strip of tape labels; active year is red.',
        'Borders are always ink (#1f1a17), never grey.',
        'Transitions: hard cut, 0 ms. Analog does not crossfade.',
      ],
    },
    imagery:
      'Thumbnails sit on the paper with a 1.5 px ink border and a 2 px hard shadow, like prints glued in an album. A faint warm tone curve (+4 red, -2 blue) is allowed on thumbnails only, never in the viewer.',
    motion: 'No fades. State changes cut. The only motion is the play triangle blinking at 1 Hz on a paused video, like a VCR.',
    moodPrompt:
      'shoebox of VHS tapes with handwritten mustard yellow labels, kodachrome red film packaging, faded cyan, cream paper album page, camcorder on-screen display date text, 1970s film box typography, flat lay brand moodboard collage',
  },
  {
    slug: '03-projector',
    number: '03',
    name: 'Projector',
    kicker: 'Cinematic dark',
    tagline: 'Lights down. Years up.',
    adjectives: ['Dramatic', 'Precise', 'Quiet'],
    scheme: 'dark',
    concept:
      'Projector turns the phone into a small screening room. A deep navy-charcoal replaces warm black, the accent is the warm white of a projector beam, and dusty teal is the only colour. Years are set in tall geometric numerals that behave like title cards. Tiles are letterboxed, the year rail is a filmstrip, and focus states are high-contrast because the room is dark.',
    voice:
      'Title-card brevity. Two or three words where possible: "1994 · Summer", "Grandpa, 2 min". Numbers are the headline; words support them.',
    voiceExamples: {
      say: ['1994 · SUMMER', 'GRANDPA, 2 MIN', 'REEL EMPTY'],
      avoid: ['Relive your favourite moments', 'Tap to explore!', 'Hmm, that did not work'],
    },
    timings: [
      ['Reel change (out)', '200 ms', 'ease-in to black'],
      ['Reel change (in)', '200 ms', 'ease-out from black'],
      ['Year title', '300 ms', 'ease-out, rises 8 pt'],
      ['Scrubber', 'live', 'linear'],
    ],
    fonts: {
      display: { family: 'Bebas Neue', import: 'Bebas+Neue', role: 'Years, titles, wordmark', fallback: 'Impact, sans-serif' },
      body: { family: 'Manrope', import: 'Manrope:wght@400;500;700', role: 'Interface and body copy', fallback: 'system-ui, sans-serif' },
      mono: { family: 'IBM Plex Mono', import: 'IBM+Plex+Mono:wght@400;500', role: 'Timecodes', fallback: 'ui-monospace, monospace' },
    },
    wordmark: { text: 'REPLAY', weight: 400, tracking: '0.12em', transform: 'uppercase', onDark: '#f5efe0', onLight: '#0b1020', opticalNote: 'Bebas Neue, wide tracking, beam white. A single teal 2 px rule sits under the baseline at 60% width, like a title card underline.' },
    colors: {
      background: { name: 'Screening room', hex: '#0b1020', role: 'App background' },
      surface: { name: 'Velvet', hex: '#141b2e', role: 'Cards, sheets, bars' },
      field: { name: 'Seat', hex: '#1d2740', role: 'Inputs, quiet buttons, chips' },
      accent: { name: 'Beam', hex: '#f5efe0', role: 'Primary action, wordmark, active states' },
      accentDeep: { name: 'Dusty teal', hex: '#4f9a9e', role: 'Secondary accent, progress, links' },
      text: { name: 'Screen white', hex: '#eef0f6', role: 'Primary text' },
      muted: { name: 'Dust', hex: '#8d95ab', role: 'Secondary text' },
      danger: { name: 'Exit sign', hex: '#ff7a7a', role: 'Errors, destructive' },
    },
    icon: {
      concept: 'One film frame, lit from below-left by a projector beam. The frame is beam white with two sprocket holes per side; the beam is a soft teal-to-transparent cone. No play triangle; the beam is the verb.',
      donts: ['Do not add a play triangle', 'Do not make the beam yellow', 'Do not show more than one frame'],
    },
    ux: {
      radius: '4px',
      tileRadius: '2px',
      border: 'none',
      shadow: 'none',
      rules: [
        'Tiles are letterboxed to 16:9 on velvet; photos float centred, never cropped.',
        'Year rail is a vertical filmstrip with sprocket holes; the active year is beam white at 28 pt Bebas.',
        'Primary buttons are beam white with screening-room text; teal only for progress and links.',
        'Section titles are Bebas Neue, 32 pt, with 0.12 em tracking.',
        'Transitions: 400 ms fade to black then fade in, like a reel change.',
      ],
    },
    imagery:
      'Footage is shown inside a letterbox with 8 px velvet bars so every tile has the same height. Thumbnails may be darkened 10% at the edges with a vignette; never brightened.',
    motion: 'Reel-change transitions: fade to background, 200 ms, then fade in, 200 ms. The scrubber is a thin teal line with a beam-white playhead.',
    moodPrompt:
      'dark home screening room, 16mm projector beam cutting through dust, deep navy velvet seats, warm white light on a small screen, dusty teal accents, tall condensed title card numerals, cinematic brand moodboard collage',
  },
  {
    slug: '04-linen',
    number: '04',
    name: 'Linen',
    kicker: 'Soft, homey, light',
    tagline: 'Where the family keeps it.',
    adjectives: ['Gentle', 'Familiar', 'Unhurried'],
    scheme: 'light',
    concept:
      'Linen is the kitchen-table version of Replay. An off-white linen background, sage and terracotta from a 1980s family kitchen, and a rounded sans that feels like a well-made children\'s book. Tiles wear photo corners, shadows are soft, years are big friendly tabs, and the empty states are written for a grandparent opening the app for the first time.',
    voice:
      'Warm and plain, like a note on the fridge. Full sentences, contractions welcome: "We found 12 people in these videos. Want to name them?" Never technical: no "clusters", "ingest" or "HLS".',
    voiceExamples: {
      say: ["We found 12 people in these videos. Want to name them?", "Grandma's garden, 1995", "Nothing here yet. Let's add your first video."],
      avoid: ['Face clusters ready for review', 'Ingest complete', 'Error 403'],
    },
    timings: [
      ['Tile press', '300 ms', 'ease-in-out, scale 102%'],
      ['Sheet present', '360 ms', 'ease-in-out'],
      ['Upload bar', '1.8 s breathe', 'ease-in-out'],
      ['Year tab', '300 ms', 'ease-in-out'],
    ],
    fonts: {
      display: { family: 'Nunito', import: 'Nunito:wght@500;700;800', role: 'Headlines, wordmark, interface', fallback: 'system-ui, sans-serif' },
      body: { family: 'Nunito', import: 'Nunito:wght@500;700;800', role: 'Body copy', fallback: 'system-ui, sans-serif' },
      mono: { family: 'JetBrains Mono', import: 'JetBrains+Mono:wght@400;500', role: 'Dates and durations, kept quiet', fallback: 'ui-monospace, monospace' },
      accent: { family: 'Caveat', import: 'Caveat:wght@500;600', role: 'Handwritten accent: captions and photo-corner notes only', fallback: 'cursive' },
    },
    wordmark: { text: 'replay', weight: 800, tracking: '-0.03em', transform: 'lowercase', onDark: '#f7f3ee', onLight: '#2b2825', opticalNote: 'Nunito 800, lowercase, pencil grey. The dot of the "y" descender is replaced by a terracotta play dot.' },
    colors: {
      background: { name: 'Linen', hex: '#f7f3ee', role: 'App background' },
      surface: { name: 'Paper white', hex: '#ffffff', role: 'Cards, sheets' },
      field: { name: 'Oat', hex: '#ece6dd', role: 'Inputs, quiet buttons, chips' },
      accent: { name: 'Terracotta', hex: '#b0532f', role: 'Primary action, play dot, selection' },
      accentDeep: { name: 'Sage', hex: '#8a9a7b', role: 'Secondary accent, people, success' },
      text: { name: 'Pencil', hex: '#2b2825', role: 'Primary text and wordmark' },
      muted: { name: 'Graphite', hex: '#6f6a64', role: 'Secondary text' },
      danger: { name: 'Brick', hex: '#b94a3a', role: 'Errors, destructive' },
    },
    icon: {
      concept: 'Two stacked photo prints, slightly fanned, on linen. The front print has a small terracotta play dot in its lower right corner. Rounded corners, soft shadow, no border.',
      donts: ['Do not show faces or real photos inside the prints', 'Do not use a hard drop shadow', 'Do not fan more than two prints'],
    },
    ux: {
      radius: '16px',
      tileRadius: '12px',
      border: 'none',
      shadow: '0 6px 18px rgba(43,40,37,0.10)',
      // Blurred box-shadows rasterise as hard blocks in PDF viewers; a filter survives.
      shadowFilter: 'drop-shadow(0 4px 8px rgba(43,40,37,0.14))',
      rules: [
        'Tiles have photo corners (four small sage triangles) when selected.',
        'Year rail is a row of large tabs, 44 pt tall, oat fill, terracotta when active.',
        'Captions can use Caveat at 18 pt; everything interactive stays in Nunito.',
        'Shadows are soft and long: 0 6px 18px at 10% pencil.',
        'Transitions: 300 ms ease-in-out with a gentle 2% scale on tiles.',
      ],
    },
    imagery:
      'Thumbnails get a 12 px radius and a soft shadow so they sit on the linen like prints on a table. A 2% warm tint is applied to very cold video frames so the page stays consistent.',
    motion: 'Soft and slow: 300 ms ease-in-out everywhere. Tiles scale to 102% on press. The upload bar breathes rather than pulses.',
    moodPrompt:
      'sunlit kitchen table with a linen tablecloth, fanned family photo prints with photo corners, sage green and terracotta ceramics, rounded friendly lettering, handwritten pencil notes, soft shadows, warm and gentle brand moodboard collage',
  },
  {
    slug: '05-signal',
    number: '05',
    name: 'Signal',
    kicker: 'Modern minimal',
    tagline: 'Your archive, in order.',
    adjectives: ['Clear', 'Dense', 'Calm'],
    scheme: 'light',
    concept:
      'Signal strips Replay to a Swiss grid: black type on white, hairline dividers, and exactly one colour, cobalt, for anything you can tap or that is happening right now. Metadata is set in a monospace so dates, counts and timecodes line up into columns. Density is high, but the rhythm is even, so the archive feels organised rather than busy.',
    voice:
      'Labels, not sentences. "1994", "12 people", "2:41". When a sentence is needed it is one line and ends without a full stop.',
    voiceExamples: {
      say: ['1994', '12 people', '2:41'],
      avoid: ['Welcome back!', 'Your memories are safe with us', 'Something went wrong, please try again later.'],
    },
    timings: [
      ['Appear', '150 ms', 'linear opacity'],
      ['Disappear', '100 ms', 'linear opacity'],
      ['Scrubber', 'live', 'linear'],
      ['Pill select', '0 ms', 'instant'],
    ],
    fonts: {
      display: { family: 'Inter Tight', import: 'Inter+Tight:wght@500;600;700', role: 'Headlines and wordmark', fallback: 'system-ui, sans-serif' },
      body: { family: 'Inter', import: 'Inter:wght@400;500;600', role: 'Interface and body copy', fallback: 'system-ui, sans-serif' },
      mono: { family: 'Geist Mono', import: 'Geist+Mono:wght@400;500', role: 'Metadata: dates, counts, timecodes', fallback: 'ui-monospace, monospace' },
    },
    wordmark: { text: 'Replay', weight: 600, tracking: '-0.04em', transform: 'none', onDark: '#ffffff', onLight: '#111111', opticalNote: 'Inter Tight 600, tight tracking, black. The symbol sits to the left at cap height with a gap equal to the width of the "l".' },
    colors: {
      background: { name: 'White', hex: '#ffffff', role: 'App background' },
      surface: { name: 'Paper', hex: '#f5f5f5', role: 'Cards, sheets' },
      field: { name: 'Hairline', hex: '#e5e5e5', role: 'Dividers, input borders, quiet buttons' },
      accent: { name: 'Cobalt', hex: '#0038ff', role: 'Every interactive and live element' },
      accentDeep: { name: 'Black', hex: '#000000', role: 'Wordmark, headlines, dark mode background' },
      text: { name: 'Black', hex: '#111111', role: 'Primary text' },
      muted: { name: 'Grey', hex: '#6b6b6b', role: 'Secondary text, metadata' },
      danger: { name: 'Signal red', hex: '#d1242b', role: 'Errors, destructive' },
    },
    icon: {
      concept: 'An abstract R built from a looping play arrow: a vertical stem, a bowl that loops back on itself and ends in an arrowhead, and a straight leg. Cobalt on white, flat, geometric, 8 pt stroke at 1024.',
      donts: ['Do not add a second colour', 'Do not round the stroke caps', 'Do not place on a gradient'],
    },
    ux: {
      radius: '4px',
      tileRadius: '0px',
      border: '1px solid #e5e5e5',
      shadow: 'none',
      rules: [
        'Tiles are square-cornered with a 1 px white gutter; no radius, no shadow.',
        'Filters are pills with a hairline border; the active pill is cobalt filled.',
        'Year rail is a mono column, right aligned; the active year is cobalt.',
        'Dividers are 1 px #e5e5e5. Never use a shadow to separate things.',
        'Transitions: 150 ms linear opacity. Nothing moves, only appears.',
      ],
    },
    imagery:
      'Thumbnails are square-cornered and tightly packed. No tints, no vignettes, no borders. The only treatment is a 1 px white gutter between tiles so the grid itself does the work.',
    motion: 'Instant and linear. 150 ms opacity on appear. The scrubber is a 2 px cobalt line; the playhead is a 12 px cobalt square.',
    moodPrompt:
      'swiss international style brand moodboard, black type on white, hairline grid, one electric cobalt blue accent, monospaced timecodes in neat columns, square cornered photo grid, Josef Muller-Brockmann poster feeling, minimal and precise',
  },
];

export function byName(name) {
  const hit = directions.find((d) => d.slug === name || d.name.toLowerCase() === String(name).toLowerCase());
  if (!hit) throw new Error(`No direction ${name}`);
  return hit;
}
