# Replay brand guides

Five directions for Replay's identity: app icon, wordmark, palette, type, UX components, sample screens and usage rules. Each is a ten-page PDF built from the same template so they can be compared side by side.

| | Direction | Feel | PDF |
| --- | --- | --- | --- |
| ![Ember](01-ember/cover.png) | **01 Ember** — evolution of the current look | Warm black, amber, refined serif. The rewind-play mark as one continuous stroke. | [Replay-Brand-01-Ember.pdf](01-ember/Replay-Brand-01-Ember.pdf) |
| ![Kodachrome](02-kodachrome/cover.png) | **02 Kodachrome** — analog nostalgia, on paper | Cream, Kodachrome red, mustard, faded cyan. Ink borders, sticker chips, camcorder OSD dates. | [Replay-Brand-02-Kodachrome.pdf](02-kodachrome/Replay-Brand-02-Kodachrome.pdf) |
| ![Projector](03-projector/cover.png) | **03 Projector** — cinematic dark | Navy-charcoal, beam white, dusty teal. Letterboxed tiles, filmstrip year rail, title-card numerals. | [Replay-Brand-03-Projector.pdf](03-projector/Replay-Brand-03-Projector.pdf) |
| ![Linen](04-linen/cover.png) | **04 Linen** — soft, homey, light | Linen, sage, terracotta. Rounded sans, photo-corner tiles, handwritten captions. | [Replay-Brand-04-Linen.pdf](04-linen/Replay-Brand-04-Linen.pdf) |
| ![Signal](05-signal/cover.png) | **05 Signal** — modern minimal | Black on white with one cobalt. Swiss grid, hairlines, mono metadata, square tiles. | [Replay-Brand-05-Signal.pdf](05-signal/Replay-Brand-05-Signal.pdf) |

## What is in each guide

1. Cover: icon, wordmark, tagline
2. Concept and personality: three words, concept, voice, mood board, say/avoid
3. App icon: hero render, iOS light/dark/tinted previews, clear space, don'ts
4. Wordmark: construction, horizontal and stacked lockups, minimum size, on dark and on light
5. Color: swatches with roles and WCAG contrast for the pairs the UI actually uses
6. Typography: families, scale, character set, a pairing in practice
7. UX components: buttons, fields, chips, tiles, year rail, selection bar, Continue watching, scrubber, error note, upload row, people chips, face tiles
8. Sample screens: stream, viewer, people
9. Imagery and motion: thumbnail treatment, motion rules, timing table
10. Dos and don'ts and the full token table

## Layout

```
docs/brand/
  directions.mjs        the single source of truth: palette, fonts, copy, rules per direction
  build.mjs             writes guide.html for each direction and renders it to PDF
  shared/guide.css      page frame (11in x 8.5in) and every component
  shared/template.mjs   the ten-page HTML template
  0N-name/
    icon.svg            hand-drawn vector master; inlined so CSS variables drive its colours
    theme.css           direction-specific overrides on top of guide.css
    images/             AI-generated renders: icon hero, mood board, three screens, wordmark in context
    guide.html          generated
    cover.png           generated, page 1 for this index
    Replay-Brand-0N-Name.pdf
```

## Building

Requires Node 22+ and Google Chrome (headless rendering). Web fonts come from Google Fonts, so the first render needs the network.

```sh
node docs/brand/build.mjs            # all five: guide.html + PDF
node docs/brand/build.mjs --thumbs   # also refresh cover.png
node docs/brand/build.mjs linen      # one direction
node docs/brand/build.mjs --html     # skip the PDF step
```

Edit `directions.mjs` to change colours, copy or rules; edit `0N-name/theme.css` for that direction's component styling; edit `shared/template.mjs` or `shared/guide.css` to change every guide at once.

## Current app

The current iOS and web look (`apps/ios/Replay/App/Theme.swift`, `apps/web/src/index.css`) is what Ember evolves from: warm black `#0c0a09`, amber `#fbbf24`, a serif wordmark and the rewind-play icon.
