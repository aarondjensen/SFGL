// scripts/test-lineup-lock-deeplinks.mjs
// ============================================================================
// The lineup-lock countdown and the #tab/<param> deep links.
//
//   - msUntilLineupLock agrees with isTournamentLocked (the countdown must hit
//     zero exactly when the lock does) in both the tee-time and hour branches
//   - formatLockCountdown rounds the way a person reads it
//   - the pill shows only when there is something to act on
//   - the hash grammar, the team/event wiring and the push deep link are in
//     place (App.jsx is not importable in Node, so these read the source)
//
//   node scripts/test-lineup-lock-deeplinks.mjs
// ============================================================================
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { msUntilLineupLock, formatLockCountdown, isTournamentLocked } from '../src/utils/index.js';
import { lockPillState } from '../src/utils/lineupLock.js';

let passed = 0;
const pending = [];
const t = (name, fn) => { const r = fn(); if (r?.then) pending.push(r.then(() => { passed++; console.log(`  ok  ${name}`); })); else { passed++; console.log(`  ok  ${name}`); } };
const read = (p) => readFileSync(p, 'utf8');

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

t('formatLockCountdown', () => {
  assert.equal(formatLockCountdown(2 * DAY + 3 * HOUR + 59 * MIN), '2d 3h');
  assert.equal(formatLockCountdown(5 * HOUR + 12 * MIN), '5h 12m');
  assert.equal(formatLockCountdown(42 * MIN), '42m');
  assert.equal(formatLockCountdown(30_000), '<1m');
  assert.equal(formatLockCountdown(0), 'now');
  assert.equal(formatLockCountdown(-5), 'now');
  assert.equal(formatLockCountdown(NaN), 'now');
});

t('tee-time branch: countdown is the instant difference', () => {
  const now = Date.parse('2026-06-10T12:00:00Z');
  const tourney = { name: 'X', firstTeeTimeISO: '2026-06-11T15:30:00Z' };
  assert.equal(msUntilLineupLock(tourney, now), 27.5 * HOUR);
});

t('tee-time branch crosses zero exactly when isTournamentLocked flips', () => {
  const teeMs = Date.now() + 90 * MIN;
  const open = { name: 'X', firstTeeTimeISO: new Date(teeMs).toISOString() };
  assert.ok(msUntilLineupLock(open) > 0 && !isTournamentLocked(open));
  const past = { name: 'X', firstTeeTimeISO: new Date(Date.now() - 90 * MIN).toISOString() };
  assert.ok(msUntilLineupLock(past) < 0 && isTournamentLocked(past));
});

t('an explicit lockHour overrides the tee time (matches isTournamentLocked)', () => {
  // lockHour outranks firstTeeTimeISO, so the tee time must NOT drive the countdown.
  const tourney = { name: 'X', startDate: '2020-01-02T12:00:00Z', lockHour: 9, firstTeeTimeISO: new Date(Date.now() + 5 * DAY).toISOString() };
  assert.ok(isTournamentLocked(tourney), 'a 2020 event is long locked');
  assert.ok(msUntilLineupLock(tourney) < 0);
});

t('hour branch: countdown is lock wall-clock minus the ET wall clock', async () => {
  const { getETNow } = await import('../api/_league.js');
  const tourney = { name: 'X', startDate: '2099-01-05T12:00:00Z', lockHour: 9 };
  const lockWall = new Date(2099, 0, 8, 9, 0, 0); // Thursday 9:00, ET wall frame
  const before = getETNow();
  const ms = msUntilLineupLock(tourney);
  const after = getETNow();
  assert.ok(ms <= lockWall - before && ms >= lockWall - after, `got ${ms}`);
  assert.ok(!isTournamentLocked(tourney));
});

t('no date and no tee time → null, not NaN', () => {
  assert.equal(msUntilLineupLock({ name: 'X' }), null);
  assert.equal(msUntilLineupLock(null), null);
});

const soon = { name: 'X', firstTeeTimeISO: new Date(Date.now() + 5 * HOUR).toISOString() };
const far  = { name: 'X', firstTeeTimeISO: new Date(Date.now() + 3 * DAY).toISOString() };
const full = { lineup: ['a', 'b', 'c', 'd', 'e'] };

t('pill: hidden when editing is closed, locked, completed or processed', () => {
  assert.equal(lockPillState({ tournament: soon, team: {}, editingOpen: false }), null);
  const locked = { name: 'X', firstTeeTimeISO: new Date(Date.now() - HOUR).toISOString() };
  assert.equal(lockPillState({ tournament: locked, team: {}, editingOpen: true }), null);
  assert.equal(lockPillState({ tournament: { ...soon, completed: true }, team: {}, editingOpen: true }), null);
  assert.equal(lockPillState({ tournament: { ...soon, processedAt: 1 }, team: {}, editingOpen: true }), null);
  assert.equal(lockPillState({ tournament: soon, team: null, editingOpen: true }), null);
});

t('pill: a full lineup with >24h to spare is silent', () => {
  assert.equal(lockPillState({ tournament: far, team: full, editingOpen: true }), null);
});

t('pill: a missing lineup always shows, and escalates under 3h', () => {
  const s = lockPillState({ tournament: far, team: { lineup: [] }, editingOpen: true });
  assert.equal(s.label, 'Lineup not set');
  assert.equal(s.urgent, false);
  const urgent = { name: 'X', firstTeeTimeISO: new Date(Date.now() + 2 * HOUR).toISOString() };
  assert.equal(lockPillState({ tournament: urgent, team: {}, editingOpen: true }).urgent, true);
});

t('pill: partial and set-but-close lineups', () => {
  assert.equal(lockPillState({ tournament: far, team: { lineup: ['a', 'b'] }, editingOpen: true }).label, 'Lineup 2/5');
  const s = lockPillState({ tournament: soon, team: full, editingOpen: true });
  assert.equal(s.label, 'Lineup set');
  assert.equal(s.complete, true);
});

t('pill: respects a configured lineup size', () => {
  assert.equal(lockPillState({ tournament: far, team: { lineup: ['a', 'b', 'c', 'd', 'e'] }, lineupSize: 6, editingOpen: true }).label, 'Lineup 5/6');
});

const app = read('src/App.jsx');

t('hash grammar: #tab/<param>, decoded, unknown tab → null', () => {
  assert.ok(/const parseHash = \(\) =>/.test(app));
  assert.ok(/indexOf\('\/'\)/.test(app) && /decodeURIComponent\(param\)/.test(app));
  assert.ok(/VALID_TAB_IDS\.has\(tabPart\)/.test(app));
});

t('tab writer compares only the tab part, so it cannot erase a deep link', () => {
  assert.ok(/\.split\('\/'\)\[0\];\s*\n\s*if \(activeTab === 'standings'\)/.test(app));
});

t('team and event deep links are wired through to the views', () => {
  assert.ok(/replaceHash\(`#rosters\/\$\{encodeURIComponent\(selectedTeam\)\}`\)/.test(app));
  assert.ok(/preferTeamId=\{parseHash\(\)\.param\}/.test(app));
  assert.ok(/focusTournament=\{tournamentFocus\}/.test(app));
  assert.ok(/preferTeamId = ''/.test(read('src/pages/RostersView.jsx')));
  assert.ok(/data-tournament=\{t\.name\}/.test(read('src/pages/TournamentsView.jsx')));
});

t('team URL uses replaceState (no history spam)', () => {
  assert.ok(/history\.replaceState\(null, '', window\.location\.pathname \+ window\.location\.search \+ hash\)/.test(app));
});

t('the lineup-lock push opens that manager\'s own roster', () => {
  assert.ok(/deepLink: `#rosters\/\$\{encodeURIComponent\(team\.id\)\}`/.test(read('api/cron.js')));
});

t('the pill is mounted for signed-in, non-guest managers', () => {
  assert.ok(/!isGuest && loggedInTeamId && \(\s*\n\s*<LineupLockPill/.test(app));
});

await Promise.all(pending);
console.log(`\n${passed} checks passed`);
