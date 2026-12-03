// scripts/test-api-auth.mjs
// ============================================================================
// Guards for the API auth posture and the rules that must agree with it.
//
//   • /api/push proves identity with a verified Firebase ID token — a bare team
//     id in the body is a claim, never a credential (it used to be the
//     credential, and team ids are guessable).
//   • the client sends that token.
//   • the secret comparison is constant-time.
//   • /api/pga-results will not fetch arbitrary URLs.
//   • the /api/field probes need CRON_SECRET.
//   • firestore.rules no longer lets a manager write the league's scoring and
//     money fields, and pins a draft pick's id to its own slot.
//
//   node scripts/test-api-auth.mjs
// ============================================================================

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
const read = (p) => readFileSync(p, 'utf8');

const mockRes = () => {
  const r = { statusCode: 200, headers: {}, body: undefined };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.end = () => r;
  return r;
};

const { safeEqual, bearerToken } = await import('../api/_auth.js');

await test('safeEqual: equal, unequal, different length, non-strings', () => {
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('abc', 'abcd'), false);
  assert.equal(safeEqual(undefined, 'abc'), false);
  assert.equal(safeEqual('', ''), true);
});

await test('bearerToken: parses, and returns empty for anything else', () => {
  assert.equal(bearerToken({ headers: { authorization: 'Bearer xyz' } }), 'xyz');
  assert.equal(bearerToken({ headers: { authorization: 'Basic xyz' } }), '');
  assert.equal(bearerToken({ headers: {} }), '');
});

await test('push.js verifies an ID token and no longer trusts a bare team id', () => {
  const src = read('api/push.js');
  assert.match(src, /verifyIdToken\(/);
  assert.match(src, /safeEqual\(/);
  assert.match(src, /team_claims/);
  assert.doesNotMatch(src, /isCommissioner\s*!==\s*true/, 'the old team-document commissioner check must be gone');
  assert.doesNotMatch(src, /Access-Control-Allow-Origin',\s*'\*'/, 'bearer-token endpoint must not allow every origin');
});

await test('every client caller of /api/push sends an Authorization header', () => {
  const src = read('src/api/pushSend.js');
  const calls = src.match(/fetch\('\/api\/push'/g) || [];
  const headers = src.match(/headers:\s*await authHeaders\(\)/g) || [];
  assert.ok(calls.length >= 2);
  assert.equal(headers.length, calls.length);
  assert.match(src, /Authorization = `Bearer \$\{token\}`/);
});

await test('CRON_SECRET is never compared with === / !==', () => {
  for (const f of ['api/cron.js', 'api/push.js', 'api/field.js']) {
    const src = read(f).split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n');
    assert.doesNotMatch(src, /(?:===|!==)\s*`Bearer \$\{cronSecret\}`/, `${f} compares the bearer secret with ===`);
    assert.doesNotMatch(src, /(?:token|providedSecret)\s*===\s*(?:cronSecret|expectedSecret)/, `${f} compares the secret with ===`);
  }
});

await test('cron auth module: secret and missing-header paths (no Firebase needed)', async () => {
  const { requireCommissioner, COMMISSIONER_ACTIONS } = await import('../api/_cronAuth.js');
  process.env.CRON_SECRET = 'test-secret';
  const never = () => { throw new Error('getApp must not be reached on these paths'); };
  assert.equal(await requireCommissioner({ headers: { authorization: 'Bearer test-secret' } }, never), null);
  assert.equal((await requireCommissioner({ headers: {} }, never)).status, 401);
  // A wrong bearer falls through to ID-token verification, which fails closed.
  const bad = await requireCommissioner({ headers: { authorization: 'Bearer nope' } }, () => { throw new Error('no app'); });
  assert.ok(bad && bad.status >= 401, 'a bad token must be refused');
  for (const a of ['notify-results', 'sync-cron-schedule', 'resync-legacy-tournaments', 'name-audit', 'pgat-stats']) {
    assert.ok(COMMISSIONER_ACTIONS.has(a), `${a} must stay commissioner-gated`);
  }
  assert.ok(!COMMISSIONER_ACTIONS.has('stamp-commissioner'), 'stamp-commissioner stays CRON_SECRET-only');
});

await test('pga-results refuses a non-pgatour ?url=', async () => {
  const { default: handler } = await import('../api/pga-results.js');
  for (const url of ['https://evil.example/x', 'http://www.pgatour.com/x', 'https://pgatour.com.evil.example/x', 'file:///etc/passwd', 'nonsense']) {
    const res = mockRes();
    await handler({ method: 'GET', query: { url }, headers: {} }, res);
    assert.equal(res.statusCode, 400, `${url} should be rejected`);
  }
});

await test('field.js probes require the CRON_SECRET', async () => {
  const { default: handler } = await import('../api/field.js');
  process.env.CRON_SECRET = 'test-secret';
  for (const query of [{ debug: '1', probe: 'https://www.espn.com/' }, { debug: '1', probeEg: '1' }]) {
    const res = mockRes();
    await handler({ method: 'GET', query, headers: {} }, res);
    assert.equal(res.statusCode, 401);
    const bad = mockRes();
    await handler({ method: 'GET', query, headers: { authorization: 'Bearer wrong' } }, bad);
    assert.equal(bad.statusCode, 401);
  }
});

await test('rules: a manager cannot write earnings, fees-by-segment or mulligans', () => {
  const rules = read('firestore.rules');
  const m = rules.match(/function managerEditableTeamFields\(\)\s*\{\s*return \[([^\]]*)\]/);
  assert.ok(m, 'managerEditableTeamFields not found');
  const fields = m[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1));
  for (const banned of ['earnings', 'segmentEarnings', 'segmentFees', 'transactionFees', 'mulligans', 'allowance']) {
    assert.ok(!fields.includes(banned), `manager may write ${banned}`);
  }
  assert.doesNotMatch(rules, /transactionFeesSane/);
});

await test('nothing reads team.transactionFees, and managers no longer write it', () => {
  // The rules can only drop the field if no manager path depends on it.
  for (const f of ['src/pages/AddDropPlayerModal.jsx', 'src/pages/RostersView.jsx']) {
    assert.doesNotMatch(read(f), /transactionFees/, `${f} still writes team.transactionFees`);
  }
});

await test('rules: a draft pick id is pinned to its own slot, padded like _pickId', () => {
  const rules = read('firestore.rules');
  assert.match(rules, /pickId == string\(request\.resource\.data\.get\('season', 0\)\)/);
  assert.match(rules, /function pad3\(/);
  assert.match(read('src/api/firebase.js'), /padStart\(3, '0'\)/, 'pad3 mirrors padStart(3) in _pickId');
});

await test('rules: a draft pick must be for a slot the team owns (slotOwners)', () => {
  const rules = read('firestore.rules');
  assert.match(rules, /function slotBelongsTo\(/);
  assert.match(rules, /slotBelongsTo\(string\(request\.resource\.data\.get\('season'/);
  const api = read('src/api/firebase.js');
  assert.match(api, /slotOwners\[String\(p\.overall\)\] = p\.teamId/, 'draftApi.set must persist the board');
  for (const k of ['orderTeamIds', 'rounds', 'limitedRounds', 'trades', 'status']) {
    assert.ok(api.includes(`'${k}'`), `draftApi.set should recompute slotOwners when ${k} changes`);
  }
});

await test('rules: member writes to shared docs are shape-checked', () => {
  const rules = read('firestore.rules');
  assert.match(rules, /key == 'players_last_updated'/);
  assert.match(rules, /request\.resource\.data\.value is map/);
});

console.log(`\n${passed} assertions passed`);
