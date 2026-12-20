// scripts/test-golf-data-client.mjs
// api/_golfData.js maps the shared golf-data service onto the shapes /api/owgr and /api/pga-results
// always returned, and returns null on ANY problem so the handlers fall back to their own scrape.
//   node scripts/test-golf-data-client.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fetchServiceOwgr, fetchServiceResults } from '../api/_golfData.js';

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
const ok = (json) => async () => ({ ok: true, status: 200, json: async () => json });
const status = (s) => async () => ({ ok: false, status: s });
const boom = async () => { throw new Error('network down'); };

await test('owgr: passes the service payload through in the shape /api/owgr returns', async () => {
  const r = await fetchServiceOwgr(ok({ count: 2, players: [{ name: 'A', worldRank: 1 }, { name: 'B', worldRank: 2 }], pagesFetched: 6, totalPages: 48 }));
  assert.deepEqual(r, { players: [{ name: 'A', worldRank: 1 }, { name: 'B', worldRank: 2 }], count: 2, pagesFetched: 6, totalPages: 48 });
});
await test('owgr: null on error, network failure, or empty list', async () => {
  assert.equal(await fetchServiceOwgr(status(502)), null);
  assert.equal(await fetchServiceOwgr(boom), null);
  assert.equal(await fetchServiceOwgr(ok({ players: [] })), null);
  assert.equal(await fetchServiceOwgr(ok({})), null);
});

const page = (extra = {}) => ({ resolvedUrl: 'https://www.pgatour.com/x/past-results', count: 1, players: [{ name: 'Ann Lee', earnings: 5000 }], status: { isFinal: false, raw: [] }, roundLeaders: { json: null, table: { round1: ['Ann Lee'], round2: [], round3: [] } }, ...extra });

await test('results: maps to { players, roundLeaders, status, resolvedUrl } and sends the right query', async () => {
  let seen;
  const f = async (url) => { seen = url; return { ok: true, json: async () => page() }; };
  const r = await fetchServiceResults({ pgaTourId: 'R2027016', name: 'The Sentry', year: '2027' }, f);
  assert.match(seen, /\/api\/v1\/official-results\?/);
  assert.match(seen, /pgaTourId=R2027016/); assert.match(seen, /name=The\+Sentry/); assert.match(seen, /year=2027/);
  assert.deepEqual(r.players, [{ name: 'Ann Lee', earnings: 5000 }]);
  assert.deepEqual(r.roundLeaders.round1, ['Ann Lee']);
  assert.equal(r.resolvedUrl, 'https://www.pgatour.com/x/past-results');
});
await test('results: round leaders are reconciled the SFGL way (table adds co-leaders the JSON dropped)', async () => {
  const r = await fetchServiceResults({ name: 'X' }, ok(page({ roundLeaders: { json: { round1: ['Ann Lee'], round2: [], round3: [] }, table: { round1: ['Ann Lee', 'Bo Kim'], round2: [], round3: [] } } })));
  assert.deepEqual(r.roundLeaders.round1, ['Ann Lee', 'Bo Kim']);
});
await test('results: a disagreement keeps the tour JSON', async () => {
  const r = await fetchServiceResults({ name: 'X' }, ok(page({ roundLeaders: { json: { round1: ['Real'], round2: [], round3: [] }, table: { round1: ['Other'], round2: [], round3: [] } } })));
  assert.deepEqual(r.roundLeaders.round1, ['Real']);
});
await test('results: null on 4xx/5xx, network failure, no players, or a payload without status', async () => {
  assert.equal(await fetchServiceResults({ name: 'X' }, status(404)), null);
  assert.equal(await fetchServiceResults({ name: 'X' }, status(502)), null);
  assert.equal(await fetchServiceResults({ name: 'X' }, boom), null);
  assert.equal(await fetchServiceResults({ name: 'X' }, ok(page({ players: [] }))), null);
  assert.equal(await fetchServiceResults({ name: 'X' }, ok(page({ status: undefined }))), null);
});

await test('handlers try the service first and keep their own scrape as the fallback', () => {
  const owgr = readFileSync('api/owgr.js', 'utf8');
  const res = readFileSync('api/pga-results.js', 'utf8');
  assert.ok(owgr.indexOf('fetchServiceOwgr()') > 0 && owgr.indexOf('fetchServiceOwgr()') < owgr.indexOf('apiweb.owgr.com') || owgr.indexOf('fetchServiceOwgr()') < owgr.indexOf('buildUrl(1)'));
  assert.ok(owgr.includes('buildUrl(1)'), 'owgr fallback scrape still present');
  assert.ok(res.includes("debug !== '1'"), '?debug=1 skips the service');
  assert.ok(res.includes('fetchServiceResults(') && res.includes('parseResults(html)'), 'results fallback parse still present');
});

await test('pgat-stats reads golf-data season-stats and no longer scrapes the FedExCup standings page', () => {
  const cron = readFileSync('api/cron.js', 'utf8');
  assert.ok(cron.includes('/api/v1/season-stats'), 'handlePgatStats calls the service');
  assert.ok(!cron.includes('pgatParseStatsFromNextData') && !cron.includes('PGAT_STATS_URLS'), 'old scraper removed');
});

console.log(`\n${passed} passed`);
