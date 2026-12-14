// scripts/test-write-safety.mjs
// ============================================================================
// Consistency guards for the write-safety and drift fixes from the app audit.
// Each one fails when two places that must agree stop agreeing, or when a
// pattern that was removed on purpose comes back.
//
//   node scripts/test-write-safety.mjs
// ============================================================================
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
const read = (p) => readFileSync(p, 'utf8');
const code = (p) => read(p).split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

// 1. A manager's edit must resolve against the FRESHEST teams, not the array the
//    handler closed over. updateTeams accepts a function for exactly this; a
//    closure array is stale across any await (a confirm dialog) and writes
//    other managers' teams back, which the rules then deny — failing the batch.
const MANAGER_WRITERS = [
  'src/pages/RostersView.jsx',
  'src/pages/AddDropPlayerModal.jsx',
  'src/components/UserSettingsModal.jsx',
  // The commissioner's keeper Tag button runs while managers tag their own.
  'src/pages/admin/SeasonRolloverPanel.jsx',
];
for (const f of MANAGER_WRITERS) {
  test(`${f} builds team updates from the live base, not a closure`, () => {
    const src = code(f);
    assert.ok(!/updateTeams\(\s*teams\b/.test(src), 'updateTeams(teams…) passes a render-time array');
    assert.ok(!/(newTeams|updatedTeams)\s*=\s*teams\.map/.test(src), 'array built from the closure `teams`');
  });
}

// 2. Server code reads the league year from SEASON, never the wall clock — on
//    Jan 1 the clock moves before the league does.
test('api/ never derives the season from the wall clock', () => {
  const offenders = readdirSync('api').filter(f => f.endsWith('.js'))
    .filter(f => /new Date\(\)\.get(UTC)?FullYear\(\)/.test(code(`api/${f}`)));
  assert.deepEqual(offenders, []);
});

// 3. Same-origin endpoints do not advertise a wildcard CORS policy.
test('public GET endpoints send no wildcard Access-Control-Allow-Origin', () => {
  const offenders = readdirSync('api').filter(f => f.endsWith('.js'))
    .filter(f => /Access-Control-Allow-Origin['"],\s*['"]\*['"]/.test(code(`api/${f}`)));
  assert.deepEqual(offenders, []);
});

// 4. The waiver processor identifies teams by id, and shares the registry logic.
test('cron waivers resolve teams by id, not by display name', () => {
  const src = code('api/cron.js');
  assert.ok(!/t\.name === w\.team/.test(src), 'matches a claim to its team by editable name');
  assert.ok(!/byTeam\[w\.team\]/.test(src), 'groups claims by editable name');
});
test('the player-attribute index has one implementation', () => {
  assert.ok(!/const attrIndex = \(\(\) =>/.test(code('api/cron.js')), 'cron carries its own copy again');
  assert.ok(/from '\.\/_registry\.js'/.test(code('api/cron.js')));
  assert.ok(/from '\.\.\/\.\.\/api\/_registry\.js'/.test(code('src/utils/sharedHelpers.js')));
});
test('the headshot override map has one definition', () => {
  assert.ok(/_headshotOverrides\.js/.test(code('api/headshots.js')));
  assert.ok(/_headshotOverrides\.js/.test(code('src/utils/headshotUtils.js')));
  assert.ok(!/'Alex Fitzpatrick':\s*'\d+'/.test(code('api/headshots.js') + code('src/utils/headshotUtils.js')));
});

// 5. Scheduler health is recorded.
test('scheduler actions stamp sfgl_data/cron_status', () => {
  assert.ok(/cron_status/.test(code('api/cron.js')));
});

// 6. A failed transaction update must reach guardedWrite.
test('transactionsApi.sync does not swallow per-document update failures', () => {
  assert.ok(!/updateDoc\([^)]*\)\.catch\(/.test(code('src/api/firebase.js')));
});

console.log(`\n${passed} passed`);
