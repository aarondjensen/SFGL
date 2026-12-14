// scripts/test-draft-room.mjs
// ============================================================================
// The draft room's pick clock and queue, and the wiring that keeps the screen
// and the rollover panel agreeing about them.
//
//   node scripts/test-draft-room.mjs
// ============================================================================
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as D from '../api/_draft.js';
import { NameSet } from '../api/_playerNames.js';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
const read = (p) => readFileSync(p, 'utf8');
const code = (p) => read(p).split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

const T0 = Date.parse('2027-01-10T01:00:00Z');

test('the clock starts when the room opened, then at the latest pick', () => {
  const state = { draftingAt: new Date(T0).toISOString() };
  assert.equal(D.clockStartedAt({ state, picks: [] }), T0);
  const picks = [
    { overall: 1, madeAt: new Date(T0 + 60000).toISOString() },
    { overall: 2, madeAt: new Date(T0 + 150000).toISOString() },
  ];
  assert.equal(D.clockStartedAt({ state, picks }), T0 + 150000);
  assert.equal(D.clockStartedAt({ state: {}, picks: [] }), null);
});

test('no pickSeconds means no clock', () => {
  assert.equal(D.pickClock({ state: { draftingAt: new Date(T0).toISOString() }, picks: [], now: T0 }), null);
  assert.equal(D.pickClock({ state: { pickSeconds: 0, draftingAt: new Date(T0).toISOString() }, picks: [], now: T0 }), null);
});

test('the clock counts down and reports overdue without forcing anything', () => {
  const state = { pickSeconds: 90, draftingAt: new Date(T0).toISOString() };
  assert.deepEqual(D.pickClock({ state, picks: [], now: T0 + 30000 }), { seconds: 90, remaining: 60, overdue: false });
  const late = D.pickClock({ state, picks: [], now: T0 + 100000 });
  assert.equal(late.overdue, true);
  assert.equal(late.remaining, -10);
});

test('clock formatting', () => {
  assert.equal(D.formatPickClock(83), '1:23');
  assert.equal(D.formatPickClock(5), '0:05');
  assert.equal(D.formatPickClock(-10), '+0:10');
});

test('queue helpers match by identity and skip taken players', () => {
  const taken = new NameSet(['Nicolai Højgaard']);
  const q = ['Nicolai Hojgaard', 'Rory McIlroy', 'Tom Kim'];
  assert.deepEqual(D.availableQueue(q, taken), ['Rory McIlroy', 'Tom Kim']);
  assert.equal(D.nextQueued(q, taken), 'Rory McIlroy');
  assert.equal(D.nextQueued([], taken), null);
  assert.equal(D.nextQueued(['Rory McIlroy'], new NameSet(['Rory McIlroy'])), null);
});

test('queue add is once-only, remove and move behave', () => {
  assert.deepEqual(D.queueAdd(['A B'], 'A B'), ['A B']);
  assert.deepEqual(D.queueAdd(['A B'], 'C D'), ['A B', 'C D']);
  assert.deepEqual(D.queueRemove(['A B', 'C D'], 'A B'), ['C D']);
  assert.deepEqual(D.queueMove(['a', 'b', 'c'], 1, -1), ['b', 'a', 'c']);
  assert.deepEqual(D.queueMove(['a', 'b'], 0, -1), ['a', 'b']);
});

// ── Wiring ──
const modal = code('src/pages/DraftModal.jsx');
const panel = code('src/pages/admin/SeasonRolloverPanel.jsx');
const queueHook = code('src/hooks/useDraftQueue.js');

test('the room and the rollover panel agree on pickSeconds and draftingAt', () => {
  assert.ok(/pickSeconds/.test(modal) && /pickSeconds/.test(panel));
  assert.ok(/\$\{DRAFT_STATUS\.DRAFTING\}At/.test(panel), 'the panel must stamp draftingAt when it opens the room');
  assert.ok(/state\?\.draftingAt/.test(read('api/_draft.js')));
});

test('the queue draft button cannot fire out of turn', () => {
  assert.ok(/disabled=\{!canPick \|\| submitting\}/.test(modal));
  assert.ok(/canPick = roomOpen/.test(modal));
});

test('queue and team tabs are only offered to a manager with a team', () => {
  assert.ok(/tabsFor\(!!myTeamId\)/.test(modal));
});

test('the queue is local to the device and keyed by season and team', () => {
  assert.ok(/localStorage/.test(queueHook));
  assert.ok(/sfgl:draftQueue:\$\{season\}:\$\{teamId\}/.test(queueHook));
});

test('the pool compares names through the identity helpers, never ===', () => {
  assert.ok(/new NameSet\(\[\.\.\.\(keptNames/.test(modal));
});

console.log(`\n${passed} passed`);
