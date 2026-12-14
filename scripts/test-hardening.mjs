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
import { readFileSync, readdirSync, existsSync } from 'node:fs';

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

await t('the app icon is built from SEASON, so it cannot go stale', async () => {
  // The year used to be baked into committed PNGs and a hand-run Python script
  // had to be remembered on rollover day. scripts/season-icons.mjs now builds
  // the icon from SEASON at build time (the sfgl-season-icons plugin), exactly
  // as the page title is. This asserts the three things that would quietly
  // bring the old failure back.
  const season = /export const SEASON = (\d{4});/.exec(read('api/_league.js'))[1];
  const { buildSeasonIcons } = await import('./season-icons.mjs');

  // 1. What the build emits says the current year.
  const icons = buildSeasonIcons(Number(season));
  assert.equal(/<title>SFGL (\d{4})<\/title>/.exec(icons['favicon/favicon.svg'])?.[1], season);
  // 2. It really is year-dependent, not a constant that happens to match today.
  assert.notEqual(icons['favicon/favicon.svg'], buildSeasonIcons(Number(season) + 1)['favicon/favicon.svg']);
  // 3. Every file the page and manifest reference exists and is the right type.
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  for (const f of ['favicon-96x96.png', 'apple-touch-icon.png', 'web-app-manifest-192x192.png', 'web-app-manifest-512x512.png']) {
    assert.ok(icons[`favicon/${f}`].subarray(0, 4).equals(PNG), `${f} is not a PNG`);
  }
  assert.equal(icons['favicon/favicon.ico'].readUInt16LE(4), 3, 'ico should carry 16, 32 and 48');
  for (const ref of read('index.html').match(/\/favicon\/[\w.-]+/g)) {
    if (ref.endsWith('site.webmanifest')) continue;
    assert.ok(icons[ref.slice(1)], `index.html references ${ref}, which the build does not emit`);
  }
  for (const { src } of JSON.parse(read('public/favicon/site.webmanifest')).icons) {
    assert.ok(icons[src.slice(1)], `the manifest references ${src}, which the build does not emit`);
  }
  // 4. Nothing committed under public/ may shadow them: Vite copies public/
  //    after the bundle, so a stale year-stamped file there would win.
  const shadows = Object.keys(icons).filter(k => existsSync(`public/${k}`));
  assert.deepEqual(shadows, [], 'committed files shadow the generated icons');
  // 5. The plugin is actually wired in.
  assert.ok(/sfgl-season-icons/.test(read('vite.config.ts')) && /buildSeasonIcons\(SEASON\)/.test(read('vite.config.ts')));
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
