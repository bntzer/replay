// Turns one direction from directions.mjs into a ten-page guide.html.
// Pure function of (direction, assets); build.mjs supplies the icon markup,
// the per-direction theme.css and which images exist.

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a, b) {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}
const onColor = (hex) => (luminance(hex) > 0.4 ? '#111111' : '#ffffff');

function fontsHref(fonts) {
  const families = [...new Set(Object.values(fonts).map((f) => f.import))];
  return `https://fonts.googleapis.com/css2?${families.map((f) => `family=${f}`).join('&')}&display=swap`;
}

function foot(d, n, title) {
  return `<div class="page-foot"><span>Replay brand guide · ${esc(d.number)} ${esc(d.name)}</span><span>${esc(title)}</span><span>${String(n).padStart(2, '0')} / 10</span></div>`;
}
function head(d, title, crumb) {
  return `<div class="page-head"><h2 class="section">${esc(title)}</h2><span class="crumb">${esc(crumb)}</span></div>`;
}

function img(assets, name, cls = 'fill', alt = '') {
  if (assets.images.has(name)) return `<img class="${cls}" src="images/${name}" alt="${esc(alt)}">`;
  return `<div class="placeholder-note">${esc(name)}<br>not generated yet</div>`;
}

export function renderGuide(d, assets) {
  const c = d.colors;
  const onAccent = onColor(c.accent.hex);
  const lightBg = d.scheme === 'dark' ? '#f5f1ea' : c.background.hex;
  const darkBg = d.scheme === 'dark' ? c.background.hex : '#0f0f10';

  const vars = `
:root {
  --bg: ${c.background.hex};
  --surface: ${c.surface.hex};
  --field: ${c.field.hex};
  --accent: ${c.accent.hex};
  --accent-deep: ${c.accentDeep.hex};
  --text: ${c.text.hex};
  --muted: ${c.muted.hex};
  --danger: ${c.danger.hex};
  --on-accent: ${onAccent};
  --font-display: '${d.fonts.display.family}', ${d.fonts.display.fallback};
  --font-body: '${d.fonts.body.family}', ${d.fonts.body.fallback};
  --font-mono: '${d.fonts.mono.family}', ${d.fonts.mono.fallback};
  --font-accent: '${(d.fonts.accent ?? d.fonts.display).family}', ${(d.fonts.accent ?? d.fonts.display).fallback};
  --wordmark-weight: ${d.wordmark.weight};
  --wordmark-tracking: ${d.wordmark.tracking};
  --wordmark-transform: ${d.wordmark.transform};
  --wordmark-color: ${d.wordmark.onDark && d.scheme === 'dark' ? d.wordmark.onDark : d.wordmark.onLight};
  --radius: ${d.ux.radius};
  --tile-radius: ${d.ux.tileRadius};
  --border: ${d.ux.border};
  --shadow: ${d.ux.shadowFilter ? 'none' : d.ux.shadow};
  --drop: ${d.ux.shadowFilter ?? 'none'};
  --ph: linear-gradient(135deg, color-mix(in srgb, var(--muted) 35%, var(--surface)), color-mix(in srgb, var(--muted) 70%, var(--surface)));
  --light-bg: ${lightBg};
  --dark-bg: ${darkBg};
  ${assets.iconVars ?? ''}
}`;

  const pairs = [
    ['Text on background', c.text.hex, c.background.hex],
    ['Muted on background', c.muted.hex, c.background.hex],
    ['Text on surface', c.text.hex, c.surface.hex],
    ['Accent on background', c.accent.hex, c.background.hex],
    ['On-accent text on accent', onAccent, c.accent.hex],
    ['Danger on background', c.danger.hex, c.background.hex],
    ['Text on field', c.text.hex, c.field.hex],
  ];

  const swatch = (s) => `<div class="swatch"><div class="sw" style="background:${s.hex}"></div><div class="info"><b>${esc(s.name)}</b><span class="hex">${s.hex}</span><div class="role">${esc(s.role)}</div></div></div>`;

  const typeScale = [
    ['Display 34', 'display', '34pt', 600, 'Summer 1994'],
    ['Title 22', 'display', '22pt', 600, 'Continue watching'],
    ['Heading 15', 'body', '15pt', 600, 'People in this video'],
    ['Body 11', 'body', '11pt', 400, 'Grandma Jo reads the card out loud while the cake is lit.'],
    ['Caption 9', 'body', '9pt', 400, '14 photos · 3 videos · Christmas morning'],
    ['Mono 9', 'mono', '9pt', 400, '1994-07-04  12:41 / 48:20'],
  ];

  const iconInline = (extraClass = '', style = '') => `<div class="icon-wrap ${extraClass}" style="${style}">${assets.icon}</div>`;
  const symbol = () => `<span class="symbol">${assets.icon}</span>`;

  const pages = [];

  // 1 Cover
  pages.push(`
<section class="page cover">
  <div class="meta"><span>REPLAY BRAND GUIDE</span><span>DIRECTION ${esc(d.number)} · ${esc(d.name.toUpperCase())}</span></div>
  <div class="hero">
    ${iconInline('', 'width:2.6in;height:2.6in')}
    <div>
      <div class="number">${esc(d.kicker)}</div>
      <div class="wordmark" style="font-size:64pt;margin:0.1in 0 0.05in">${esc(d.wordmark.text)}</div>
      <div class="tagline">${esc(d.tagline)}</div>
    </div>
  </div>
  <div class="meta"><span>${esc(d.adjectives.join(' · '))}</span><span>${new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long' })}</span></div>
</section>`);

  // 2 Concept
  pages.push(`
<section class="page">
  ${head(d, 'Concept and personality', 'Who Replay is in this direction')}
  <div class="body cols cols-12">
    <div class="stack">
      <div>
        <h3>Three words</h3>
        <div style="font-family:var(--font-display);font-size:26pt;line-height:1.15;letter-spacing:var(--display-tracking,-0.01em);text-transform:var(--display-transform,none)">${d.adjectives.map(esc).join('<br>')}</div>
      </div>
      <div>
        <h3>Concept</h3>
        <p>${esc(d.concept)}</p>
      </div>
      <div>
        <h3>Voice</h3>
        <p class="small" style="color:var(--text)">${esc(d.voice)}</p>
      </div>
    </div>
    <div class="stack" style="gap:0.12in">
      <div class="frame wide">${img(assets, 'moodboard.png', 'fill', 'Mood board')}</div>
      <div>
        <h3 style="margin-top:0.08in">Say / avoid</h3>
        <div class="say-avoid">
          <div>${d.voiceExamples.say.map((q) => `<div class="q say">${esc(q)}</div>`).join('')}</div>
          <div>${d.voiceExamples.avoid.map((q) => `<div class="q avoid">${esc(q)}</div>`).join('')}</div>
        </div>
      </div>
    </div>
  </div>
  ${foot(d, 2, 'Concept')}
</section>`);

  // 3 App icon
  pages.push(`
<section class="page">
  ${head(d, 'App icon', 'Master, iOS variants, clear space')}
  <div class="body cols cols-2">
    <div class="stack">
      <div style="display:flex;gap:0.3in;align-items:flex-start">
        <div class="frame" style="width:2.1in;height:2.1in;flex:none;border-radius:22.37%">${img(assets, 'icon-hero.png', 'fill', 'Icon hero render')}</div>
        <div>
          <h3>Concept</h3>
          <p class="small" style="color:var(--text)">${esc(d.icon.concept)}</p>
          <h3 style="margin-top:0.15in">Master</h3>
          <p class="small">1024 × 1024, no alpha, corners square. iOS applies the squircle mask. Left: generated hero render. Right: the vector master as iOS shows it in light, dark and tinted modes.</p>
        </div>
      </div>
      <div>
        <h3>Do not</h3>
        ${d.icon.donts.map((t) => `<div class="dont">${esc(t)}</div>`).join('')}
      </div>
      <div>
        <h3>Clear space</h3>
        <div style="display:flex;gap:0.3in;align-items:center">
          <div class="clearspace">${iconInline()}<span class="tick" style="top:2px;left:50%;transform:translateX(-50%)">x/8</span><span class="tick" style="left:2px;top:50%;transform:translateY(-50%) rotate(-90deg)">x/8</span></div>
          <p class="small" style="max-width:2.6in">Keep one eighth of the icon width clear on every side when the symbol sits next to other marks. Minimum rendered size: 29 pt.</p>
        </div>
      </div>
    </div>
    <div class="stack">
      <h3>On the home screen</h3>
      <div class="ios-wall light">
        <div class="slot"></div><div class="slot"></div><div class="slot live">${iconInline()}</div><div class="slot"></div><div class="slot"></div>
      </div>
      <div class="ios-wall dark">
        <div class="slot"></div><div class="slot"></div><div class="slot live">${iconInline('', `--icon-bg:${darkBg}`)}</div><div class="slot"></div><div class="slot"></div>
      </div>
      <div class="ios-wall tint">
        <div class="slot"></div><div class="slot"></div><div class="slot live">${iconInline('tinted', '--icon-bg:#1a1c24; --icon-fg:#e8e8ec; --icon-accent:#e8e8ec; --icon-label:#9a9ca8; --icon-paper:#1a1c24; --icon-secondary:#9a9ca8')}</div><div class="slot"></div><div class="slot"></div>
      </div>
      <div class="small" style="display:grid;grid-template-columns:repeat(3,1fr);gap:0.2in;font-family:var(--font-mono);font-size:7.5pt">
        <span>Light: default master</span><span>Dark: background to ${esc(darkBg)}</span><span>Tinted: monochrome, iOS tints it</span>
      </div>
    </div>
  </div>
  ${foot(d, 3, 'App icon')}
</section>`);

  // 4 Wordmark
  pages.push(`
<section class="page">
  ${head(d, 'Wordmark', 'Construction, lockups, minimum size')}
  <div class="body cols cols-2">
    <div class="stack">
      <div>
        <h3>Construction</h3>
        <div class="wordmark" style="font-size:72pt;padding:0.15in 0;border-top:1px dashed var(--muted);border-bottom:1px dashed var(--muted)">${esc(d.wordmark.text)}</div>
        <p class="small" style="margin-top:0.1in">${esc(d.wordmark.opticalNote)}</p>
      </div>
      <div>
        <h3>Lockups</h3>
        <div style="display:flex;gap:0.5in;align-items:center">
          <div class="lockup wordmark" style="font-size:30pt">${symbol()}<span>${esc(d.wordmark.text)}</span></div>
          <div class="lockup wordmark stacked" style="font-size:20pt">${symbol()}<span>${esc(d.wordmark.text)}</span></div>
        </div>
        <p class="small" style="margin-top:0.12in">Horizontal for navigation bars and documents. Stacked for splash and sign-in. The symbol is never used without its circle of clear space.</p>
      </div>
      <div>
        <h3>Minimum size</h3>
        <div style="display:flex;gap:0.4in;align-items:baseline">
          <span class="wordmark" style="font-size:16pt">${esc(d.wordmark.text)}</span><span class="small mono">16 pt on screen</span>
          <span class="wordmark" style="font-size:9pt">${esc(d.wordmark.text)}</span><span class="small mono">9 pt in print</span>
        </div>
      </div>
    </div>
    <div class="stack">
      <h3>On dark and on light</h3>
      <div style="background:${darkBg};border-radius:var(--radius);padding:0.35in;display:flex;align-items:center;justify-content:center;flex:1;--icon-fg:${d.wordmark.onDark};--icon-bg:${darkBg};border:1px solid color-mix(in srgb, var(--text) 10%, transparent)">
        <div class="lockup wordmark" style="font-size:40pt;color:${d.wordmark.onDark}">${symbol()}<span>${esc(d.wordmark.text)}</span></div>
      </div>
      <div style="background:${lightBg};border-radius:var(--radius);padding:0.35in;display:flex;align-items:center;justify-content:center;flex:1;--icon-fg:${d.wordmark.onLight};--icon-bg:${lightBg};border:1px solid color-mix(in srgb, var(--text) 10%, transparent)">
        <div class="lockup wordmark" style="font-size:40pt;color:${d.wordmark.onLight}">${symbol()}<span>${esc(d.wordmark.text)}</span></div>
      </div>
      <p class="small">On dark: ${d.wordmark.onDark}. On light: ${d.wordmark.onLight}. Never set the wordmark in any other colour, and never over a photograph without a solid panel.</p>
    </div>
  </div>
  ${foot(d, 4, 'Wordmark')}
</section>`);

  // 5 Color
  pages.push(`
<section class="page">
  ${head(d, 'Color', 'Palette, roles, contrast')}
  <div class="body stack">
    <div class="swatches">${Object.values(c).map(swatch).join('')}</div>
    <div class="cols cols-21" style="height:auto;flex:1;min-height:0">
      <div>
        <h3>Contrast (WCAG 2.1)</h3>
        <table class="contrast">
          <tr><th>Pair</th><th>Sample</th><th>Ratio</th><th>Normal text</th><th>Large / UI</th></tr>
          ${pairs
            .map(([label, fg, bg]) => {
              const r = contrast(fg, bg);
              return `<tr><td>${esc(label)}</td><td><span class="sample" style="color:${fg};background:${bg}">Summer 1994</span></td><td class="ratio">${r.toFixed(2)} : 1</td><td class="${r >= 4.5 ? 'pass' : 'fail'}">${r >= 4.5 ? 'AA' : r >= 3 ? 'fail (AA)' : 'fail'}</td><td class="${r >= 3 ? 'pass' : 'fail'}">${r >= 3 ? 'AA' : 'fail'}</td></tr>`;
            })
            .join('')}
        </table>
      </div>
      <div>
        <h3>Rules</h3>
        <ul class="small" style="color:var(--text)">
          <li>Background, surface and field are the only three layers. Do not invent a fourth.</li>
          <li>Accent marks one thing per screen: the primary action, or the current selection.</li>
          <li>${esc(c.accentDeep.name)} is for ${esc(c.accentDeep.role.toLowerCase())}; it is never a button fill.</li>
          <li>Danger is reserved for errors and destructive confirmations.</li>
          <li>Thumbnails and video frames are never tinted with brand colours.</li>
        </ul>
      </div>
    </div>
  </div>
  ${foot(d, 5, 'Color')}
</section>`);

  // 6 Typography
  pages.push(`
<section class="page">
  ${head(d, 'Typography', 'Families and scale')}
  <div class="body type-specimen">
    <div>
      <h3>Scale</h3>
      ${typeScale
        .map(([label, fam, size, weight, sample]) => `<div class="type-row"><span class="label">${esc(label)}</span><span style="font-family:var(--font-${fam});font-size:${size};font-weight:${weight};line-height:1.15;${fam === 'display' ? 'letter-spacing:var(--display-tracking,-0.01em);text-transform:var(--display-transform,none);' : ''}">${esc(sample)}</span></div>`)
        .join('')}
      <p class="small" style="margin-top:0.15in">Line height 1.15 for display, 1.45 for body. Numerals are tabular in the mono face so dates and timecodes line up.</p>
      <h3 style="margin-top:0.2in">Character set</h3>
      <div class="charset">ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789 &amp;.,:;!?·–—</div>
      <div class="pairing">
        <div class="section-title" style="font-size:16pt">Christmas 1998</div>
        <div style="font-size:9.5pt">Tape 3 of 4. Grandma Jo reads the card out loud while the cake is lit.</div>
        <div class="mono small" style="margin-top:0.04in">1998-12-25 · 48:20 · 6 people</div>
      </div>
    </div>
    <div>
      ${['display', 'body', 'mono', ...(d.fonts.accent ? ['accent'] : [])]
        .map((k) => {
          const f = d.fonts[k];
          return `<div class="font-card"><div class="glyphs" style="font-family:var(--font-${k});${k === 'display' ? 'letter-spacing:var(--display-tracking,-0.01em);text-transform:var(--display-transform,none);font-weight:600;' : ''}">Aa Rr 1994</div><div class="name">${esc(f.family)}</div><div class="use">${esc(f.role)}</div><div class="use mono">fallback: ${esc(f.fallback)}</div></div>`;
        })
        .join('')}
    </div>
  </div>
  ${foot(d, 6, 'Typography')}
</section>`);

  // 7 Components
  pages.push(`
<section class="page">
  ${head(d, 'UX components', 'Built with the tokens on pages 5 and 6')}
  <div class="body components">
    <div class="phone">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.12in">
        <span class="wordmark" style="font-size:16pt">${esc(d.wordmark.text)}</span>
        <span class="small mono">842 photos · 96 videos</span>
      </div>
      <div class="chips" style="margin-bottom:0.12in"><span class="chip active">All</span><span class="chip">Photos</span><span class="chip">Videos</span><span class="chip">Newest first</span></div>
      <div class="continue" style="margin-bottom:0.14in"><div class="thumb"></div><div><div class="title">Continue watching</div><div class="sub">Christmas 1998 · 31 min left</div></div></div>
      <div class="section-title">1994</div>
      <div class="caption" style="margin:0 0 0.06in">Summer · Lake house · 23 items</div>
      <div class="tiles">
        <div class="tile"><div class="ph"></div><span class="dur">2:41</span></div>
        <div class="tile selected"><div class="ph"></div><span class="pick"></span></div>
        <div class="tile"><div class="ph"></div></div>
        <div class="tile"><div class="ph"></div><span class="dur">12:08</span></div>
        <div class="tile"><div class="ph"></div></div>
        <div class="tile"><div class="ph"></div><span class="dur">0:14</span></div>
      </div>
      <div class="caption">Tiles · ${esc(d.ux.tileRadius)} radius · ${esc(d.ux.border === 'none' ? 'no border' : d.ux.border)}</div>
    </div>
    <div>
      <div class="comp"><h3>Buttons</h3><div class="btn prominent">Continue with Google</div><div class="btn">Add photos and videos</div></div>
      <div class="comp"><h3>Field</h3><div class="field">Search people, places, years</div></div>
      <div class="comp"><h3>Selection bar</h3><div class="selection-bar"><span>3 selected</span><span class="actions"><span>Tag</span><span>Date</span><span>Share</span></span></div></div>
      <div class="comp"><h3>Scrubber</h3><div class="scrubber"><div class="fill"></div><div class="head"></div></div><div class="timecode"><span>12:41</span><span>48:20</span></div></div>
      <div class="comp"><h3>Error note</h3><div class="error-note">That invite link has expired. Ask the library owner for a new one.</div></div>
      <div class="comp"><h3>Upload row</h3><div class="upload-row"><div class="thumb"></div><div style="flex:1"><div class="name">IMG_4312.MOV</div><div class="bar"></div><div class="meta">54% · 212 MB of 391 MB</div></div></div></div>
    </div>
    <div>
      <div class="comp"><h3>People chips</h3><div class="chips"><span class="chip person"><i></i>Grandma Jo</span><span class="chip person"><i></i>Dad</span><span class="chip person active"><i style="background:var(--on-accent)"></i>Name this face</span></div></div>
      <div class="comp"><h3>Face tiles</h3><div class="face-grid"><div><div class="face"></div>Jo</div><div><div class="face"></div>Sam</div><div><div class="face"></div><span class="small">Unnamed</span></div></div></div>
      <div class="comp"><h3>Year rail</h3><div class="year-rail" style="align-items:flex-start;flex-direction:row;flex-wrap:wrap;gap:0.1in"><span class="y">1992</span><span class="y">1993</span><span class="y active">1994</span><span class="y">1995</span><span class="y">1996</span><span class="y">1997</span></div></div>
      <div class="comp"><h3>Rules</h3><ul class="small" style="color:var(--text)">${d.ux.rules.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div>
    </div>
  </div>
  ${foot(d, 7, 'Components')}
</section>`);

  // 8 Screens
  pages.push(`
<section class="page">
  ${head(d, 'Sample screens', 'Stream, viewer, people')}
  <div class="body screens">
    <figure><div class="shot">${img(assets, 'screen-stream.png', 'fill', 'Stream screen')}</div><figcaption><b>Stream</b><span>Year-organised grid with the rail, filters and Continue watching.</span></figcaption></figure>
    <figure><div class="shot">${img(assets, 'screen-player.png', 'fill', 'Player screen')}</div><figcaption><b>Viewer</b><span>Footage as shot, chapters and people under the frame.</span></figcaption></figure>
    <figure><div class="shot">${img(assets, 'screen-people.png', 'fill', 'People screen')}</div><figcaption><b>People</b><span>Face clusters to name, review and merge.</span></figcaption></figure>
  </div>
  ${foot(d, 8, 'Screens')}
</section>`);

  // 9 Imagery and motion
  pages.push(`
<section class="page">
  ${head(d, 'Imagery and motion', 'How old footage is presented')}
  <div class="body cols cols-2">
    <div class="stack">
      <div><h3>Thumbnails and frames</h3><p>${esc(d.imagery)}</p></div>
      <div><h3>Motion</h3><p>${esc(d.motion)}</p></div>
      <div><h3>Empty states</h3><p class="small" style="color:var(--text)">An empty library shows the stacked lockup, one sentence in the brand voice, and a single ${esc(c.accent.name.toLowerCase())} button. Nothing else.</p></div>
      <div class="tiles" style="grid-template-columns:repeat(4,1fr);max-width:4.6in">
        <div class="tile" style="aspect-ratio:4/3"><div class="ph"></div><span class="dur">4:3</span></div>
        <div class="tile" style="aspect-ratio:4/3"><div class="ph" style="inset:0 12%;"></div><span class="dur">pillarbox</span></div>
        <div class="tile" style="aspect-ratio:4/3"><div class="ph" style="inset:12% 0"></div><span class="dur">letterbox</span></div>
        <div class="tile" style="aspect-ratio:4/3"><div class="ph" style="filter:grayscale(1)"></div><span class="dur">never tinted</span></div>
      </div>
    </div>
    <div class="stack" style="gap:0.12in">
      <div class="frame wide">${img(assets, 'wordmark-context.png', 'fill', 'Wordmark in context')}</div>
      <div>
        <h3 style="margin-top:0.08in">Timing</h3>
        <table class="mini"><tr><th>Transition</th><th>Duration</th><th>Curve</th></tr>
        ${d.timings.map(([t, dur, curve]) => `<tr><td>${esc(t)}</td><td class="v">${esc(dur)}</td><td class="v">${esc(curve)}</td></tr>`).join('')}
        </table>
      </div>
    </div>
  </div>
  ${foot(d, 9, 'Imagery')}
</section>`);

  // 10 Dos and don'ts + tokens
  const tokenRows = [
    ...Object.entries(c).map(([k, s]) => [`color.${k}`, s.hex, s.role, s.hex]),
    ['font.display', d.fonts.display.family, d.fonts.display.role],
    ['font.body', d.fonts.body.family, d.fonts.body.role],
    ['font.mono', d.fonts.mono.family, d.fonts.mono.role],
    ...(d.fonts.accent ? [['font.accent', d.fonts.accent.family, d.fonts.accent.role]] : []),
    ['radius.control', d.ux.radius, 'Buttons, fields, cards'],
    ['radius.tile', d.ux.tileRadius, 'Thumbnails'],
    ['border', d.ux.border, 'Cards, chips, tiles'],
    ['shadow', d.ux.shadow, 'Cards, chips'],
  ];
  pages.push(`
<section class="page">
  ${head(d, "Dos and don'ts", 'And every token on one page')}
  <div class="body cols cols-2">
    <div class="dos-donts">
      <div><h3>Do</h3><ul>
        <li class="do">Let the footage be the brightest or most saturated thing on screen.</li>
        <li class="do">Name years, places and people plainly; they are the content.</li>
        <li class="do">Use one accent per screen.</li>
        <li class="do">Keep the three surface layers and nothing more.</li>
        <li class="do">Write in the voice on page 2.</li>
        ${d.ux.rules.slice(0, 2).map((t) => `<li class="do">${esc(t)}</li>`).join('')}
      </ul></div>
      <div><h3>Don't</h3><ul>
        ${d.icon.donts.map((t) => `<li class="dont">${esc(t)}</li>`).join('')}
        <li class="dont">Recolour, tint or sharpen old footage.</li>
        <li class="dont">Use the wordmark in a second typeface or colour.</li>
      </ul></div>
    </div>
    <div>
      <h3>Tokens</h3>
      <table class="tokens">
        <tr><th>Token</th><th>Value</th><th>Use</th></tr>
        ${tokenRows.map(([k, v, use, dot]) => `<tr><td class="k">${esc(k)}</td><td class="v">${dot ? `<span class="dot" style="background:${dot}"></span>` : ''}${esc(v)}</td><td>${esc(use)}</td></tr>`).join('')}
      </table>
    </div>
  </div>
  ${foot(d, 10, 'Tokens')}
</section>`);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Replay brand guide · ${esc(d.number)} ${esc(d.name)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="${fontsHref(d.fonts)}">
<link rel="stylesheet" href="../shared/guide.css">
<style>${vars}</style>
${assets.theme ? `<style>\n${assets.theme}\n</style>` : ''}
</head>
<body>
${pages.join('\n')}
</body>
</html>
`;
}
