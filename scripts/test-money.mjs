// scripts/test-money.mjs — the "$" section's arithmetic (api/_money.js).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { settleBet, betsNetByTeam, moneyLedger, seasonLeader } from '../api/_money.js';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

test('one-on-one: loser pays winner the stake', () => {
  assert.deepEqual(settleBet({ result: 'for', for: [{ teamId: 'a', stake: 10 }], against: [{ teamId: 'b', stake: 10 }] }),
    { b: -10, a: 10 });
});
test('lopsided stakes ("Tim 20, Pace 30") — winner collects the loser\'s stake', () => {
  const n = settleBet({ result: 'for', for: [{ teamId: 'tim', stake: 20 }], against: [{ teamId: 'pace', stake: 30 }] });
  assert.equal(n.tim, 30); assert.equal(n.pace, -30);
});
test('many-on-one splits the pot by stake and is zero-sum', () => {
  const n = settleBet({ result: 'against',
    for: [{ teamId: 'a', stake: 10 }],
    against: [{ teamId: 'b', stake: 10 }, { teamId: 'c', stake: 30 }] });
  assert.equal(n.a, -10); assert.equal(n.b, 2.5); assert.equal(n.c, 7.5);
  assert.equal(Object.values(n).reduce((s, x) => s + x, 0), 0);
});
test('pending and push move nothing', () => {
  const b = { for: [{ teamId: 'a', stake: 5 }], against: [{ teamId: 'b', stake: 5 }] };
  assert.deepEqual(settleBet({ ...b, result: 'pending' }), {});
  assert.deepEqual(settleBet({ ...b, result: 'push' }), {});
});
test('nets add across bets', () => {
  const win = { result: 'for', for: [{ teamId: 'a', stake: 10 }], against: [{ teamId: 'b', stake: 10 }] };
  const loss = { result: 'against', for: [{ teamId: 'a', stake: 4 }], against: [{ teamId: 'b', stake: 4 }] };
  assert.deepEqual(betsNetByTeam([win, loss]), { a: 6, b: -6 });
});

const teams = [{ id: 't1', name: 'One' }, { id: 't2', name: 'Two' }];
const done = (earn) => ({ name: 'E', completed: true, results: { teams: { t1: { totalEarnings: earn[0] }, t2: { totalEarnings: earn[1] } } } });

test('season prize is projected until every event is complete', () => {
  const tournaments = [done([5, 1]), { name: 'Last', completed: false }];
  assert.equal(seasonLeader(tournaments).final, false);
  const l = moneyLedger({ teams, tournaments, transactions: [], settings: { buyIn: 100, seasonPrize: 500 }, bets: [] });
  const one = l.rows.find(r => r.teamId === 't1');
  assert.equal(one.seasonPrizeProjected, true);
  assert.equal(one.net, -100, 'a projected prize must not count toward net');
});
test('final season prize, swing wins, buy-in and bets roll into net', () => {
  const tx = [{ type: 'swing_winner', teamId: 't1', team: 'One', segment: 'Swing 1', amount: 40 }];
  const bets = [{ result: 'for', for: [{ teamId: 't1', stake: 10 }], against: [{ teamId: 't2', stake: 10 }] }];
  const l = moneyLedger({ teams, tournaments: [done([5, 1])], transactions: tx,
    settings: { buyIn: 100, seasonPrize: 500, buyInPaid: { t1: true } }, bets });
  const one = l.rows.find(r => r.teamId === 't1');
  const two = l.rows.find(r => r.teamId === 't2');
  assert.equal(one.net, 40 + 500 + 10 - 100);
  assert.equal(two.net, -10 - 100);
  assert.equal(l.totals.buyInCollected, 100);
});
test('the swing winner is matched by teamId even after a rename', () => {
  const tx = [{ type: 'swing_winner', teamId: 't2', team: 'Old Name', segment: 'Swing 1', amount: 25 }];
  const l = moneyLedger({ teams, tournaments: [], transactions: tx, settings: {}, bets: [] });
  assert.equal(l.rows.find(r => r.teamId === 't2').swingTotal, 25);
});
test('api/_money.js stays importable by the serverless functions (no src/ imports)', () => {
  assert.ok(!/from\s+['"]\.\.\/src/.test(readFileSync('api/_money.js', 'utf8')));
});

test('the bet fields the app writes are exactly the ones side_bets create allows', () => {
  const rules = readFileSync('firestore.rules', 'utf8');
  const allowed = rules.match(/hasOnly\(\s*\[([^\]]+)\]/g)
    .map(m => m.match(/'(\w+)'/g).map(x => x.slice(1, -1)))
    .find(a => a.includes('against'));
  const sheet = readFileSync('src/pages/MoneyView.jsx', 'utf8');
  const written = ['season', 'title', 'result', 'for', 'against', 'createdBy'];
  written.forEach(k => assert.ok(allowed.includes(k), `rules reject field ${k}`));
  assert.ok(allowed.includes('createdAt'), 'sideBetsApi.add stamps createdAt');
  assert.ok(sheet.includes('createdBy: loggedInTeamId'), 'MoneyView must stamp createdBy');
});

console.log(`\n${passed} passed`);
