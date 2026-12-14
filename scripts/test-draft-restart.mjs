// scripts/test-draft-restart.mjs
// ============================================================================
// Consistency guards for the draft restart and the LIV retirement.
//
//   node scripts/test-draft-restart.mjs
// ============================================================================
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
const read = (p) => readFileSync(p, 'utf8');
const code = (p) => read(p).split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

const panel = code('src/pages/admin/SeasonRolloverPanel.jsx');
const restart = panel.slice(panel.indexOf('const handleRestart'), panel.indexOf('const handleApply'));
const begin = panel.slice(panel.indexOf('const handleBegin'), panel.indexOf('const handleFinalize'));
const finalize = panel.slice(panel.indexOf('const handleFinalize'), panel.indexOf('const move'));

// firestore.rules only lets a manager create a pick while status == 'drafting'.
// Wiping first would leave the draft open while its board is deleted under it.
test('restart leaves the drafting status BEFORE it deletes any pick', () => {
  assert.ok(restart.length > 50, 'handleRestart not found');
  const status = restart.indexOf('DRAFT_STATUS.FINALIZED');
  const clear = restart.indexOf('clearPicks');
  assert.ok(status > -1 && clear > -1, 'restart must set the status and clear the picks');
  assert.ok(status < clear, 'status must change before the picks are cleared');
});

// Keepers are independent of the draft: reopening tagging would re-prompt every
// manager for keepers they have already declared.
test('restart returns to FINALIZED, never reopens keeper tagging or the setup state', () => {
  assert.ok(!/DRAFT_STATUS\.(KEEPERS|SETUP)/.test(restart), 'restart must land in finalized, not keepers/setup');
  assert.ok(/status:\s*DRAFT_STATUS\.FINALIZED/.test(restart));
  const hook = code('src/hooks/useDraft.js');
  assert.ok(/keepersOpen:\s*status === DRAFT_STATUS\.KEEPERS/.test(hook));
  assert.ok(!/SETUP/.test(code('src/components/OffseasonBar.jsx')), 'the bar must stay silent in setup');
});

test('the commissioner can edit keepers until they are finalized, and cannot keep a drafted player', () => {
  assert.ok(/LazyKeeperTagModal/.test(panel) && /setTagging\(id\)/.test(panel));
  assert.ok(/has already been drafted/.test(panel), 'a keeper who is already drafted must be refused');
});

test('restart keeps the draft inputs: order, rounds, trades, keepers', () => {
  assert.ok(!/orderTeamIds|trades|rounds|keepers\s*:/.test(restart.replace(/the draft order, round counts[^']*/i, '')),
    'restart must not touch the order, rounds, trades or keeper tags');
});

test('restart refuses once the rollover has been applied', () => {
  assert.ok(/DRAFT_STATUS\.COMPLETE/.test(restart), 'no COMPLETE guard in handleRestart');
  assert.ok(/status !== DRAFT_STATUS\.COMPLETE &&/.test(panel), 'button is offered after the rollover');
});

// Advancing years of service is not idempotent: a second run would add a second year.
test('begin writes the advancing marker before any team changes, and never advances twice', () => {
  assert.ok(begin.length > 50, 'handleBegin not found');
  assert.ok(begin.indexOf('advancingAt:') > -1 && begin.indexOf('advancingAt:') < begin.indexOf('advanceLeagueYears({ teams: prev'));
  assert.ok(/!advanced && !interrupted/.test(begin), 'advance must be skipped when already advanced or interrupted');
  assert.ok(/prev => advanceLeagueYears/.test(begin), 'teams change must be a function of the freshest teams');
});

test('finalize keeps keepers, releases the pool, and runs before the room opens', () => {
  assert.ok(/keepKeepers: true/.test(finalize) && /releasedRegistryOverrides/.test(finalize));
  assert.ok(/status !== DRAFT_STATUS\.KEEPERS/.test(finalize), 'finalize only from keepers');
  assert.ok(/status: DRAFT_STATUS\.FINALIZED/.test(finalize));
  assert.ok(/status !== DRAFT_STATUS\.FINALIZED/.test(panel.slice(panel.indexOf('const handleOpenRoom'), panel.indexOf('const handleRestart'))),
    'the room opens only from finalized');
});

test('the draft state rules still gate manager picks on status == drafting', () => {
  assert.ok(/status', ''\) == 'drafting'/.test(read('firestore.rules')));
});

// LIV no longer exists: nothing may hide a golfer for having been on it.
const walk = (d) => readdirSync(d).flatMap(f => {
  const p = join(d, f);
  return statSync(p).isDirectory() ? walk(p) : /\.(jsx?|tsx?)$/.test(f) ? [p] : [];
});
test('no LIV roster, flag or panel is left in the app', () => {
  assert.ok(!existsSync('src/pages/admin/LivIneligiblePanel.jsx'));
  const offenders = walk('src').filter(f => /isLiv|is_liv|LIV_GOLF_ROSTER|LivIneligible/.test(code(f)));
  assert.deepEqual(offenders, []);
});

console.log(`\n${passed} passed`);
