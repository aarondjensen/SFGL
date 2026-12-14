// scripts/season-icons.mjs
// ============================================================================
// The season-stamped web icons ("SFGL" over the year), built from SEASON at
// BUILD time.
//
// This used to be scripts/generate-season-icons.py, run by hand on rollover day
// (it needed fonttools, Pillow, cairosvg and a font download) with the PNGs
// committed. That made the icon the one place the year was baked in rather than
// read from SEASON, and test-hardening existed only to nag when the two
// drifted. Generating it here, from the same constant the page title reads,
// removes the step — and the guard has nothing left to guard.
//
// The SVG is built from Montserrat glyph OUTLINES (no <text>, so it renders the
// same with no font installed) and every raster is drawn from that one SVG, so
// the files cannot disagree with each other. Layout constants were fitted
// against the 2026 icon and reproduce it to within anti-aliasing.
//
// Consumed by the `sfgl-season-icons` plugin in vite.config.ts, which emits the
// files into dist/favicon/ and serves them in dev. Nothing is committed under
// public/favicon except the manifest, which names no year.
//
// Capacitor's native launcher icons carry no year, so they are not touched.
// ============================================================================

import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';

const require = createRequire(import.meta.url);
const opentype = require('opentype.js');

export const ICON_BG = '#081228';
export const ICON_FG = '#ffffff';

// [text, weight, ink-top, ink-bottom, ink-left, ink-right] on the 512 canvas.
// A null text is the year.
const ROWS = [
  ['SFGL', 700, 131, 234, 41, 472],
  [null, 300, 303, 400, 43, 467],
];

const fontCache = new Map();
const loadFont = (weight) => {
  if (!fontCache.has(weight)) {
    const file = require.resolve(`@fontsource/montserrat/files/montserrat-latin-${weight}-normal.woff`);
    const buf = readFileSync(file);
    fontCache.set(weight, opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)));
  }
  return fontCache.get(weight);
};

const num = (v) => v.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');

/** Outlines for `text`, tracked so the ink exactly fills left..right × top..bottom. */
const rowPath = (font, text, top, bottom, left, right) => {
  let x = 0;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const pieces = [];
  for (const ch of text) {
    const g = font.charToGlyph(ch);
    const b = g.getBoundingBox();           // font units, y up
    pieces.push({ g, gx: x });
    minX = Math.min(minX, x + b.x1); maxX = Math.max(maxX, x + b.x2);
    minY = Math.min(minY, b.y1);     maxY = Math.max(maxY, b.y2);
    x += g.advanceWidth;
  }
  const scale = (bottom - top) / (maxY - minY);
  const track = ((right - left) - (maxX - minX) * scale) / (text.length - 1);
  return pieces.map(({ g, gx }, i) => {
    const ox = left + (gx - minX) * scale + track * i;
    const oy = top + maxY * scale;          // font y is up, SVG y is down
    const P = (px, py) => `${num(ox + px * scale)} ${num(oy - py * scale)}`;
    return g.path.commands.map((c) => {
      switch (c.type) {
        case 'M': return `M${P(c.x, c.y)}`;
        case 'L': return `L${P(c.x, c.y)}`;
        case 'C': return `C${P(c.x1, c.y1)} ${P(c.x2, c.y2)} ${P(c.x, c.y)}`;
        case 'Q': return `Q${P(c.x1, c.y1)} ${P(c.x, c.y)}`;
        default:  return 'Z';
      }
    }).join('');
  }).join('');
};

/** The icon as an SVG string. */
export const buildSeasonIconSvg = (year) => {
  const d = ROWS.map(([text, weight, top, bottom, left, right]) =>
    rowPath(loadFont(weight), text ?? String(year), top, bottom, left, right)).join('');
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">'
    + `<title>SFGL ${year}</title>`
    + `<rect width="512" height="512" fill="${ICON_BG}"/>`
    + `<path fill="${ICON_FG}" d="${d}"/></svg>\n`
  );
};

const png = (svg, size) => Buffer.from(new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng());

/** A .ico whose entries are embedded PNGs (valid since Vista; every browser reads it). */
const ico = (images) => {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, data }, i) => {
    const o = 6 + 16 * i;
    head.writeUInt8(size, o); head.writeUInt8(size, o + 1);
    head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(data.length, o + 8); head.writeUInt32LE(offset, o + 12);
    offset += data.length;
  });
  return Buffer.concat([head, ...images.map(i => i.data)]);
};

/** Every icon file for a season, as { 'favicon/…': Buffer|string }. */
export const buildSeasonIcons = (year) => {
  const svg = buildSeasonIconSvg(year);
  return {
    'favicon/favicon.svg': svg,
    'favicon/favicon-96x96.png': png(svg, 96),
    'favicon/apple-touch-icon.png': png(svg, 180),
    'favicon/web-app-manifest-192x192.png': png(svg, 192),
    'favicon/web-app-manifest-512x512.png': png(svg, 512),
    'favicon/favicon.ico': ico([16, 32, 48].map(size => ({ size, data: png(svg, size) }))),
  };
};
