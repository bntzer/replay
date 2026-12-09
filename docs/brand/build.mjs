#!/usr/bin/env node
// Builds the five Replay brand guides.
//
//   node docs/brand/build.mjs            write guide.html and render every PDF
//   node docs/brand/build.mjs --html     only write guide.html files
//   node docs/brand/build.mjs --thumbs   also rasterise page 1 of each guide to cover.png
//   node docs/brand/build.mjs ember      only one direction (by slug or name)
//
// Rendering uses the headless Chrome that ships with Google Chrome on macOS.
// Web fonts come from Google Fonts, so the first render needs the network.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { directions } from './directions.mjs';
import { renderGuide } from './shared/template.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const only = args.filter((a) => !a.startsWith('--'));

const picked = only.length
  ? directions.filter((d) => only.some((o) => d.slug === o || d.name.toLowerCase() === o.toLowerCase()))
  : directions;
if (!picked.length) throw new Error(`No direction matches ${only.join(', ')}`);

/** Inline icon.svg so the guide's CSS custom properties reach its fills. */
function loadIcon(dir) {
  const raw = readFileSync(path.join(dir, 'icon.svg'), 'utf8');
  const defaults = raw.match(/<svg[^>]*\sstyle="(--icon-[^"]*)"/)?.[1] ?? '';
  const markup = raw
    .replace(/<\?xml[^>]*>\s*/, '')
    .replace(/<!--[\s\S]*?-->\s*/g, '')
    .replace(/\sstyle="--icon-[^"]*"/, '') // drop the standalone defaults; :root carries them instead
    .trim();
  return { markup, defaults };
}

function pdfName(d) {
  return `Replay-Brand-${d.number}-${d.name}.pdf`;
}

function chrome(extra, url) {
  execFileSync(
    CHROME,
    ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-pdf-header-footer', '--virtual-time-budget=15000', '--run-all-compositor-stages-before-draw', ...extra, url],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
}

for (const d of picked) {
  const dir = path.join(here, d.slug);
  const imagesDir = path.join(dir, 'images');
  mkdirSync(imagesDir, { recursive: true });

  const themePath = path.join(dir, 'theme.css');
  const icon = loadIcon(dir);
  const assets = {
    icon: icon.markup,
    iconVars: icon.defaults,
    theme: existsSync(themePath) ? readFileSync(themePath, 'utf8') : '',
    images: new Set(readdirSync(imagesDir).filter((f) => /\.(png|jpe?g|webp)$/i.test(f))),
  };

  const html = renderGuide(d, assets);
  const htmlPath = path.join(dir, 'guide.html');
  writeFileSync(htmlPath, html);
  console.log(`wrote ${path.relative(process.cwd(), htmlPath)} (${assets.images.size} images)`);

  if (flags.has('--html')) continue;

  const out = path.join(dir, pdfName(d));
  chrome([`--print-to-pdf=${out}`], `file://${htmlPath}`);
  console.log(`rendered ${path.relative(process.cwd(), out)}`);

  if (flags.has('--thumbs')) {
    const cover = path.join(dir, 'cover.png');
    // One page is 11in x 8.5in at CSS 96 dpi.
    chrome(['--window-size=1056,816', `--screenshot=${cover}`], `file://${htmlPath}`);
    console.log(`rendered ${path.relative(process.cwd(), cover)}`);
  }
}
