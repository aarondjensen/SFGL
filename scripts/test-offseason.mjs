// scripts/test-offseason.mjs
// ============================================================================
// The offseason flow: the new season advances every limited player at once,
// keepers are tagged against those advanced counts, finalizing releases
// everyone else, and managers are reminded 24 hours before each deadline.
//
//   node scripts/test-offseason.mjs
// ============================================================================
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
const code = (p) => readFileSync(p, 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

const D = await import('../api/_draft.js');
const L = await import('../api/_league.js');

const yellow = (name, stars) => ({ name, limited: true, unlimited: false, stars, yearsOfService: stars, starts: 7 });
const blue   = (name) => ({ name, limited: false, unlimited: true, stars: 0, yearsOfService: 1, starts: 3 });
const white  = (name) => ({ name, limited: false, unlimited: false, stars: 0, yearsOfService: 0, starts: 3 });

console.log('\nthe new season advances limited players at once');

test('every limited player gains a year; nobody else moves', () => {
  assert.equal(D.advanceYearsOfService(yellow('A', 1)).stars, 2);
  assert.equal(D.advanceYearsOfService(yellow('A', 1)).yearsOfService, 2, 'stars and years are one number');
  assert.deepEqual(D.advanceYearsOfService(blue('B')), blue('B'));
  assert.deepEqual(D.advanceYearsOfService(white('C')), white('C'));
});

test('a limited row stored on zero stars is advanced from the one it displays', () => {
  assert.equal(D.advanceYearsOfService(yellow('A', 0)).stars, 2);
});

test('a limited player on three years has AGED OUT and cannot be selected', () => {
  const p = D.advanceYearsOfService(yellow('Old', 3));
  const s = D.keeperStatus(p);
  assert.equal(s.agedOut, true);
  assert.equal(s.limited.eligible, false);
  assert.throws(() => D.keptPlayerAttrs(p, 'limited'), /cannot be kept/);
});

test('the aged-out reason is the wording the league asked for', () => {
  assert.equal(D.keeperStatus(D.advanceYearsOfService(yellow('Old', 3))).limited.reason,
    'Aged out — 3 years of service');
});

test('two years served is kept into a third and final season', () => {
  const p = D.advanceYearsOfService(yellow('Late', 2));
  const s = D.keeperStatus(p);
  assert.equal(s.agedOut, false);
  assert.equal(s.limited.eligible, true);
  assert.equal(s.limited.starsIfKept, 3);
});

test('keeping a yellow player adds NOTHING further — the year was already added', () => {
  const adv = D.advanceYearsOfService(yellow('Kept', 1));
  assert.equal(D.keptPlayerAttrs(adv, 'limited').stars, 2, 'not 3');
});

test('a blue keeper promoted to yellow arrives on year two; a white one on year one', () => {
  assert.equal(D.keeperStatus(blue('B')).limited.starsIfKept, 2);
  assert.equal(D.keptPlayerAttrs(blue('B'), 'limited').stars, 2);
  assert.equal(D.keptPlayerAttrs(white('W'), 'limited').stars, 1);
});

test('advance + keep still lands inside the set the years audit allows', () => {
  // plausibleStars audits the archive against the counts the rollover produces.
  // It must keep agreeing with the real pipeline now that the year is added
  // earlier, or the audit would flag every honest season.
  for (const prior of [yellow('A', 1), yellow('B', 2), blue('C'), white('D')]) {
    const kept = D.keptPlayerAttrs(D.advanceYearsOfService(prior), 'limited').stars;
    assert.ok(D.plausibleStars(prior).has(kept), `${prior.name}: kept at ${kept}`);
  }
});

console.log('\nadvancing the league');

const TEAMS = [
  { id: 't1', name: 'One', roster: [yellow('Stored', 1), white('Plain')] },
  { id: 't2', name: 'Two', roster: [yellow('Lagging', 1)] },
];
// Effective rosters: t1 also holds a limited player who arrived by transaction
// (in no stored array), and t2's registry-hydrated count is ahead of its stored one.
const EFFECTIVE = {
  t1: [yellow('Stored', 1), white('Plain'), yellow('ByTransaction', 2)],
  t2: [yellow('Lagging', 2)],
};

test('stored rosters, the registry overrides and the report all agree', () => {
  const { teams, overrides, report } = D.advanceLeagueYears({ teams: TEAMS, rosters: EFFECTIVE });
  assert.equal(teams[0].roster.find(p => p.name === 'Stored').stars, 2);
  assert.equal(teams[0].roster.find(p => p.name === 'Plain').stars, 0);
  assert.equal(overrides.Stored.stars, 2);
  // Arrived by transaction: no stored entry, so the override is the only carrier.
  assert.equal(teams[0].roster.some(p => p.name === 'ByTransaction'), false);
  assert.equal(overrides.ByTransaction.stars, 3);
  assert.equal(overrides.Plain, undefined, 'a white player is not touched');
  assert.equal(report.length, 3);
});

test('the effective count is the authority when the stored one lags the registry', () => {
  const { teams, overrides } = D.advanceLeagueYears({ teams: TEAMS, rosters: EFFECTIVE });
  assert.equal(teams[1].roster[0].stars, 3, 'stored 1 must not win over effective 2');
  assert.equal(overrides.Lagging.stars, 3);
});

test('the report says who has aged out', () => {
  const { report } = D.advanceLeagueYears({
    teams: [{ id: 'x', roster: [yellow('Done', 3), yellow('Fine', 1)] }],
    rosters: {},
  });
  assert.deepEqual(report.filter(r => r.agedOut).map(r => r.name), ['Done']);
});

test('the input teams are not mutated', () => {
  const before = JSON.stringify(TEAMS);
  D.advanceLeagueYears({ teams: TEAMS, rosters: EFFECTIVE });
  assert.equal(JSON.stringify(TEAMS), before);
});

console.log('\nfinalize releases, the draft fills');

test('the lifecycle has a finalized state between keepers and drafting', () => {
  assert.equal(D.DRAFT_STATUS.FINALIZED, 'finalized');
  assert.ok(Object.values(D.DRAFT_STATUS).includes('finalized'));
});

test('finalizing keeps only keepers and leaves the tags for the draft', () => {
  const team = {
    id: 'a', name: 'A', keepers: { limited: 'Y', unlimited: 'W' },
    roster: [D.advanceYearsOfService(yellow('Y', 1)), white('W'), white('Released'), yellow('Gone', 5)],
  };
  const roster = D.rolloverRoster({ team, keepers: team.keepers });
  assert.deepEqual(roster.map(p => p.name), ['Y', 'W']);
  const next = D.rolloverTeam({ team, roster, mulligans: { a: 1 }, keepKeepers: true });
  assert.deepEqual(next.keepers, team.keepers);
  assert.equal(next.roster.length, 2);
  assert.deepEqual(next.lineup, []);
  assert.equal(D.rolloverTeam({ team, roster }).keepers, null, 'default still clears the tags');
});

test('the draft then adds picks after the keepers, coloured by round', () => {
  const team = { id: 'a', name: 'A', keepers: { limited: 'Y' }, roster: [yellow('Y', 2)] };
  const out = D.draftedRoster({
    team,
    picks: [{ overall: 9, round: 3, player: 'Late' }, { overall: 1, round: 1, player: 'Early' }],
    limitedRounds: 2,
  });
  assert.deepEqual(out.map(p => p.name), ['Y', 'Early', 'Late']);
  assert.deepEqual(out.map(p => p.limited), [true, true, false]);
  assert.equal(D.completedTeam({ team, roster: out }).keepers, null);
});

test('a keeper cannot also be drafted, by any spelling', () => {
  const team = { id: 'a', name: 'A', roster: [white('Nicolas Echavarria')] };
  assert.throws(() => D.draftedRoster({ team, picks: [{ overall: 1, round: 1, player: 'Nico Echavarria' }] }),
    /already on the roster/);
});

console.log('\nreminders go out 24 hours before, once per date');

const AT = '2027-01-10T01:00:00.000Z';
const at = Date.parse(AT);
const H = 3600e3;

test('not yet due before the 24-hour window', () => {
  assert.equal(D.reminderDue({ at: AT, now: at - 25 * H }), false);
});
test('due from 24 hours out until the event', () => {
  assert.equal(D.reminderDue({ at: AT, now: at - 24 * H }), true);
  assert.equal(D.reminderDue({ at: AT, now: at - 1 * H }), true);
});
test('not due once the event has passed', () => {
  assert.equal(D.reminderDue({ at: AT, now: at }), false);
  assert.equal(D.reminderDue({ at: AT, now: at + H }), false);
});
test('sent once: a second ping inside the window does nothing', () => {
  assert.equal(D.reminderDue({ at: AT, now: at - 2 * H, sentFor: AT }), false);
});
test('moving the event re-arms it — the old date\'s reminder named the wrong time', () => {
  const moved = new Date(at + 24 * H).toISOString();
  assert.equal(D.reminderDue({ at: moved, now: at - 2 * H + 24 * H, sentFor: AT }), true);
});
test('an event set less than a day out is reminded at the next ping, not skipped', () => {
  assert.equal(D.reminderDue({ at: AT, now: at - 3 * H }), true);
});
test('a missing or garbage date never fires', () => {
  assert.equal(D.reminderDue({ at: undefined }), false);
  assert.equal(D.reminderDue({ at: 'soon' }), false);
});

console.log('\nthe commissioner schedules in Eastern time, from any device');

test('winter and summer both land on the right instant', () => {
  assert.equal(L.etWallToIso('2027-01-09T20:00'), '2027-01-10T01:00:00.000Z');   // EST, UTC-5
  assert.equal(L.etWallToIso('2027-07-09T20:00'), '2027-07-10T00:00:00.000Z');   // EDT, UTC-4
});
test('an input round-trips through the stored instant', () => {
  for (const w of ['2027-01-09T20:00', '2027-06-01T07:15', '2027-11-20T23:59']) {
    assert.equal(L.isoToEtWall(L.etWallToIso(w)), w);
  }
});
test('garbage in, null out', () => {
  assert.equal(L.etWallToIso(''), null);
  assert.equal(L.etWallToIso('Jan 9'), null);
});
test('the display string names the zone and is device-independent', () => {
  assert.equal(L.formatETDateTime('2027-01-10T01:00:00.000Z'), 'Sat, Jan 9 · 8:00 PM ET');
});
test('countdown reads days and hours, then hours and minutes, then nothing', () => {
  const now = Date.parse('2027-01-07T00:00:00Z');
  assert.equal(L.formatCountdown('2027-01-09T04:00:00Z', now), '2d 4h');
  assert.equal(L.formatCountdown('2027-01-07T05:12:00Z', now), '5h 12m');
  assert.equal(L.formatCountdown('2027-01-06T00:00:00Z', now), '');
});

console.log('\nwording and wiring');

test('the keeper sheet says what the league asked it to say', () => {
  const modal = code('src/pages/KeeperTagModal.jsx');
  assert.ok(/🔒/.test(modal), 'locked rows carry the lock');
  assert.ok(/keep him → year \$\{slotStatus\.starsIfKept\} of \$\{status\.maxYears\}/.test(modal));
  assert.ok(!/or he returns to the draft with nothing/.test(modal), 'the old blue warning is gone');
});

test('the 24-hour reminder is a scheduler action, and a notification the manager can mute', () => {
  const cron = code('api/cron.js');
  assert.ok(/'offseason-reminder'/.test(cron.slice(cron.indexOf('SCHEDULER_ACTIONS'), cron.indexOf('SCHEDULER_ACTIONS') + 300)));
  assert.ok(/case 'offseason-reminder'/.test(cron));
  assert.ok(/reminderDue/.test(cron), 'the cron must use the shared window rule');
  assert.ok(/'offseason'/.test(code('api/_constants.js')));
  assert.ok(/key: 'offseason'/.test(code('src/api/pushNotifications.js')));
});

console.log(`\n${passed} passed`);
