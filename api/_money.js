// api/_money.js
// ============================================================================
// Who owes what, who has won what — the "$" section's arithmetic.
//
// Lives in api/ with the other shared rules so the browser and any future cron
// (a "buy-in reminder" push, say) read the same numbers. Pure: no Firestore, no
// clock, nothing to mock.
//
// FOUR MONEY STREAMS PER TEAM
// ---------------------------
//   buy-in        what the manager put in (settings.buyIn), and whether the
//                 commish has marked it paid (settings.buyInPaid[teamId])
//   fees          waiver / free-agent fees. These are NOT lost money — they are
//                 the swing pots — but they are real out-of-pocket dollars, so
//                 a manager's position is wrong without them.
//   swing wins    swing_winner transactions. The award is written once by the
//                 cron / commish (computeSwingAward) with the pot on tx.amount.
//   season prize  the season-earnings leader, paid settings.seasonPrize once
//                 every non-alternate event is complete. Before that the row is
//                 flagged `projected` so the UI can say "if the season ended
//                 today" rather than claim a winner.
//   side bets     the betting board. Pari-mutuel per bet — see settleBet.
//
// Dollars throughout. Tournament earnings are a different currency (they are
// the scoring unit, in the hundreds of thousands) and never mix into this file
// except to pick the season leader.
// ============================================================================

import { txBelongsToTeam } from './_league.js';
import { getSeasonEarningsByTeam, getSeasonFeesForTeam } from './_rules.js';

const cents = (n) => Math.round((Number(n) || 0) * 100) / 100;

export const BET_RESULTS = ['pending', 'for', 'against', 'push'];

const teamKey = (t) => t.id || t.name;

// ── Side bets ────────────────────────────────────────────────────────────────
// A bet has two sides, each a list of { teamId, stake }:
//
//   { id, season, title, result, for: [{teamId, stake}], against: [{teamId, stake}] }
//
// Settlement is pari-mutuel: every loser pays their own stake, and the pot
// they paid is split among the winners in proportion to THEIR stakes. For the
// ordinary one-on-one bet that is simply "loser pays winner the stake". It is
// also what makes the sheet's lopsided entries ("Tim 20, Pace 30") come out
// right with no special case — Tim wins, Pace pays 30, Tim collects 30.
//
// Zero-sum by construction. If the winning side staked nothing there is nobody
// to pay, so nothing moves (rather than the pot vanishing).
export const settleBet = (bet) => {
  const net = {};
  if (!bet || (bet.result !== 'for' && bet.result !== 'against')) return net;

  const winners = bet[bet.result] || [];
  const losers  = bet[bet.result === 'for' ? 'against' : 'for'] || [];
  const winStake = winners.reduce((s, p) => s + (Number(p.stake) || 0), 0);
  const pot      = losers.reduce((s, p) => s + (Number(p.stake) || 0), 0);
  if (winStake <= 0 || pot <= 0) return net;

  losers.forEach(p => { net[p.teamId] = cents((net[p.teamId] || 0) - (Number(p.stake) || 0)); });
  winners.forEach(p => {
    net[p.teamId] = cents((net[p.teamId] || 0) + pot * ((Number(p.stake) || 0) / winStake));
  });
  return net;
};

// Net by teamId across a list of bets.
export const betsNetByTeam = (bets) => {
  const out = {};
  (bets || []).forEach(b => {
    Object.entries(settleBet(b)).forEach(([id, n]) => { out[id] = cents((out[id] || 0) + n); });
  });
  return out;
};

// Dollars still riding on open bets, by teamId — "at risk".
export const betsOpenStakeByTeam = (bets) => {
  const out = {};
  (bets || []).filter(b => !b.result || b.result === 'pending').forEach(b => {
    [...(b.for || []), ...(b.against || [])].forEach(p => {
      out[p.teamId] = cents((out[p.teamId] || 0) + (Number(p.stake) || 0));
    });
  });
  return out;
};

// ── Season prize ─────────────────────────────────────────────────────────────
export const isSeasonComplete = (tournaments) => {
  const real = (tournaments || []).filter(t => !t.isAlternate);
  return real.length > 0 && real.every(t => t.completed);
};

// { teamId, earnings, final } | null. `final` is false until the last event is
// in, so a caller cannot pay out a leader who is merely leading.
export const seasonLeader = (tournaments) => {
  const top = Object.entries(getSeasonEarningsByTeam(tournaments))
    .sort((a, b) => b[1] - a[1])[0];
  if (!top || !(top[1] > 0)) return null;
  return { teamId: top[0], earnings: top[1], final: isSeasonComplete(tournaments) };
};

// ── The ledger ───────────────────────────────────────────────────────────────
export const moneyLedger = ({ teams, tournaments, transactions, settings, bets }) => {
  const s = settings || {};
  const buyIn = cents(s.buyIn);
  const prize = cents(s.seasonPrize);
  const leader = seasonLeader(tournaments);
  const betNet = betsNetByTeam(bets);
  const atRisk = betsOpenStakeByTeam(bets);

  const rows = (teams || []).map(team => {
    const id = teamKey(team);
    const swingWins = (transactions || [])
      .filter(tx => tx.type === 'swing_winner' && txBelongsToTeam(tx, team))
      .map(tx => ({ segment: tx.segment, amount: cents(tx.amount) }));
    const swingTotal = cents(swingWins.reduce((n, w) => n + w.amount, 0));
    const isLeader = leader?.teamId === id;
    const seasonPrize = isLeader ? prize : 0;
    const fees = cents(getSeasonFeesForTeam(transactions, s, team));
    const bets$ = cents(betNet[id] || 0);

    return {
      teamId: id,
      team,
      buyIn,
      buyInPaid: !!s.buyInPaid?.[id],
      fees,
      swingWins,
      swingTotal,
      seasonPrize,
      // Only a real award once the season is over; until then it is a preview.
      seasonPrizeProjected: isLeader && !leader.final,
      bets: bets$,
      atRisk: atRisk[id] || 0,
      // Position: what they have won less what they have put in. Fees are
      // already inside the swing pots that other managers win, so they stay a
      // cost here.
      net: cents(swingTotal + (leader?.final ? seasonPrize : 0) + bets$ - buyIn - fees),
    };
  });

  return {
    rows,
    leader,
    totals: {
      buyIn: cents(rows.reduce((n, r) => n + r.buyIn, 0)),
      buyInCollected: cents(rows.filter(r => r.buyInPaid).reduce((n, r) => n + r.buyIn, 0)),
    },
  };
};
