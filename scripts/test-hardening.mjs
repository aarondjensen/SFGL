// scripts/test-hardening.mjs
// ============================================================================
// Guards for the cross-cutting rules an audit turned up. Each one is a thing
// that is easy to undo by accident and would not fail any other check.
//
//   1. No hardcoded season YEAR in static assets. The manifest, privacy and
//      support pages are not built from SEASON, so a year written there goes
//      stale on rollover day.
//   2. Public GET endpoints use api/_cors.js, never `Allow-Origin: *`.
//   3. /api/live has exactly one client (src/utils/liveFeed.js), which dedupes.
//   4. Collection-replacing writes (setAll) stay out of view code.
//   5. Toasts announce themselves to assistive tech.
//
//   node scripts/test-hardening.mjs
// ============================================================================
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

let passed = 0;
const t = async (name, fn) => { await fn(); passed++; console.log(`  ok  ${name}`); };
const read = (p) => readFileSync(p, 'utf8');

await t('static assets carry no hardcoded year', () => {
  const manifest = JSON.parse(read('public/favicon/site.webmanifest'));
  assert.ok(!/\b20\d\d\b/.test(manifest.name), `manifest name "${manifest.name}" has a year`);
  for (const f of ['public/privacy.html', 'public/support.html']) {
    assert.ok(!/©\s*20\d\d/.test(read(f)), `${f} has a dated copyright line`);
  }
});

await t('app icon year matches SEASON', () => {
  // The year is baked into the icon PNGs, so unlike the page title it can't
  // follow SEASON at build time. generate-season-icons.py stamps it into the
  // SVG <title>; bumping SEASON without re-running it fails here.
  const season = /export const SEASON = (\d{4});/.exec(read('api/_league.js'))[1];
  const iconYear = /<title>SFGL (\d{4})<\/title>/.exec(read('public/favicon/favicon.svg'))?.[1];
  assert.equal(iconYear, season, `icon says ${iconYear}, SEASON is ${season} — run scripts/generate-season-icons.py ${season}`);
});

await t('manifest icons declare any and maskable separately', () => {
  const { icons } = JSON.parse(read('public/favicon/site.webmanifest'));
  assert.ok(icons.every((i) => i.purpose === 'any' || i.purpose === 'maskable'));
  assert.ok(icons.some((i) => i.purpose === 'maskable'));
});

await t('no API route answers Allow-Origin: *', () => {
  for (const f of readdirSync('api').filter((n) => n.endsWith('.js'))) {
    assert.ok(!/Access-Control-Allow-Origin['"],\s*['"]\*['"]/.test(read(`api/${f}`)), `api/${f} allows any origin`);
  }
});

await t('applyCors reflects only our origins and always varies on Origin', async () => {
  const { applyCors, originIsOurs } = await import('../api/_cors.js');
  const run = (origin) => {
    const h = {};
    applyCors({ headers: { origin } }, { setHeader: (k, v) => { h[k] = v; } });
    return h;
  };
  assert.equal(run('https://www.sfglgolf.com')['Access-Control-Allow-Origin'], 'https://www.sfglgolf.com');
  assert.equal(run('http://localhost:5173')['Access-Control-Allow-Origin'], 'http://localhost:5173');
  assert.equal(run('https://evil.example')['Access-Control-Allow-Origin'], undefined);
  assert.equal(run(undefined)['Access-Control-Allow-Origin'], undefined);
  assert.equal(run('https://evil.example').Vary, 'Origin');
  assert.equal(originIsOurs('https://www.sfglgolf.com.evil.example'), false);
});

await t('/api/live is fetched only through liveFeed', () => {
  const offenders = [];
  const walk = (d) => readdirSync(d, { withFileTypes: true }).forEach((e) => {
    const p = `${d}/${e.name}`;
    if (e.isDirectory()) return walk(p);
    if (!/\.(jsx?|tsx?)$/.test(e.name) || p.endsWith('liveFeed.js')) return;
    if (/fetch\(\s*['"`]\/api\/live['"`]/.test(read(p))) offenders.push(p);
  });
  walk('src');
  assert.deepEqual(offenders, []);
});

await t('liveFeed collapses concurrent and recent calls into one request', async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; return { ok: true, json: async () => ({ players: [1] }) }; };
  const { fetchLiveShared, _resetLiveFeed } = await import('../src/utils/liveFeed.js');
  _resetLiveFeed();
  const [a, b] = await Promise.all([fetchLiveShared(), fetchLiveShared()]);
  await fetchLiveShared();
  assert.equal(calls, 1);
  assert.deepEqual(a, b);
});

await t('tournamentNamesMatch rejects a lone generic word', async () => {
  const { tournamentNamesMatch: m } = await import('../src/utils/liveFeed.js');
  assert.ok(m('RBC Heritage presented by Boeing', 'RBC Heritage'));
  assert.ok(!m('U.S. Open', 'RBC Canadian Open'));
  assert.ok(!m('', 'RBC Heritage'));
});

await t('setAll for collections is not called from view code', () => {
  const offenders = [];
  const walk = (d) => readdirSync(d, { withFileTypes: true }).forEach((e) => {
    const p = `${d}/${e.name}`;
    if (e.isDirectory()) return walk(p);
    if (/^src\/pages\/(?!admin\/)/.test(p) && /\.(jsx?)$/.test(e.name) && /(transactionsApi|tournamentsApi|teamsApi)\.setAll\(/.test(read(p))) offenders.push(p);
  });
  walk('src/pages');
  assert.deepEqual(offenders, [], 'route writes through the hook, which guards them');
});

await t('toasts announce themselves', () => {
  const s = read('src/pages/DialogContext.jsx');
  assert.ok(/role=\{toast\.type === 'error' \? 'alert' : 'status'\}/.test(s));
});

console.log(`\n${passed} checks passed`);
