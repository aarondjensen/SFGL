// scripts/test-fetch-timeouts.mjs
// ============================================================================
// Every outbound HTTP call in api/ must have a timeout, so a hung upstream
// (pgatour.com, ESPN, an odds book, Brevo, our own /api/*) fails fast instead
// of holding the serverless function until Vercel kills it.
//
//   node scripts/test-fetch-timeouts.mjs
// ============================================================================
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

// 1. No raw fetch() in api/ unless the same call sets its own `signal`.
await test('api/ has no raw fetch() without a signal (use fetchT from api/_fetch.js)', () => {
  const offenders = [];
  for (const f of readdirSync('api').filter((n) => n.endsWith('.js') && n !== '_fetch.js')) {
    const src = readFileSync(`api/${f}`, 'utf8');
    for (const m of src.matchAll(/(?<![\w.$])fetch\(/g)) {
      const lineStart = src.lastIndexOf('\n', m.index) + 1;
      if (/^\s*(\/\/|\*)/.test(src.slice(lineStart, m.index))) continue;
      const window = src.slice(m.index, m.index + 400);
      if (!/signal\s*:/.test(window)) offenders.push(`api/${f}:${src.slice(0, m.index).split('\n').length}`);
    }
  }
  assert.deepEqual(offenders, [], `raw fetch() without a timeout: ${offenders.join(', ')}`);
});

// 2. fetchT itself: times out, passes through a fast response, and honours a caller's signal.
const { fetchT } = await import('../api/_fetch.js');
const srv = createServer((req, res) => { if (req.url !== '/slow') res.end('ok'); }).listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const base = `http://127.0.0.1:${srv.address().port}`;

await test('fetchT rejects with TimeoutError when the server never answers', async () => {
  const t0 = Date.now();
  await assert.rejects(fetchT(`${base}/slow`, {}, 200), (e) => e.name === 'TimeoutError');
  assert.ok(Date.now() - t0 < 2000, 'should fail near the timeout, not hang');
});
await test('fetchT returns a fast response and forwards options', async () => {
  const r = await fetchT(`${base}/fast`, { headers: { Accept: 'text/plain' } }, 1000);
  assert.equal(await r.text(), 'ok');
});
await test("fetchT honours the caller's own AbortSignal", async () => {
  const c = new AbortController();
  setTimeout(() => c.abort(), 50);
  await assert.rejects(fetchT(`${base}/slow`, { signal: c.signal }, 5000), (e) => e.name === 'AbortError');
});

srv.closeAllConnections?.();
srv.close();
console.log(`\n${passed} passed`);
