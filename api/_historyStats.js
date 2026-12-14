// api/_historyStats.js — the arithmetic behind the Stats page, kept out of the
// component so it can be tested and so the browser and any future cron/export
// agree on what a "title" or an "average finish" is. Shared module (see
// api/_league.js for why it lives under api/).
//
// Inputs are the documents api/_history.js defines: history_records and
// history_swings. These are the league's PUBLISHED numbers, so the table below
// reports them as published rather than recomputing from lines.

import { MANAGERS } from './_history.js';

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const mean = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/**
 * One row per manager, ranked by titles then total earnings.
 *
 * `records`  — history_records data (champion + per-manager wins/finish)
 * `swings`   — history_swings data (2013+; each team's earnings per swing)
 *
 * avgFinish is over the years the record book HAS a finish for; 2011-2012 are
 * partly blank in the workbook, so `finishYears` says how many it rests on.
 * earnings only counts 2013+, the years the swing table covers — `earningsYears`
 * says so rather than letting a smaller number pose as a career total.
 */
export function managerTable(records, swings) {
  return MANAGERS.map(m => {
    const titles = records.filter(r => r.champion?.managerId === m.id).map(r => r.season).sort((a, b) => a - b);
    const per = records.map(r => ({ season: r.season, ...(r.managers || []).find(x => x.managerId === m.id) }));
    const finishes = per.map(p => num(p.finish)).filter(v => v !== null);
    const mine = swings.filter(w => w.managerId === m.id);
    const best = mine.reduce((b, w) => (num(w.total) !== null && (!b || w.total > b.total) ? w : b), null);
    return {
      managerId: m.id, manager: m.name, titles, titleCount: titles.length,
      avgFinish: mean(finishes), finishYears: finishes.length,
      eventWins: per.reduce((n, p) => n + (num(p.eventWins) ?? 0), 0),
      nonStartWins: per.reduce((n, p) => n + (num(p.nonStartWins) ?? 0), 0),
      earnings: mine.reduce((n, w) => n + (num(w.total) ?? 0), 0), earningsYears: mine.length,
      best: best ? { season: best.season, total: best.total, teamLabel: best.teamLabel } : null,
    };
  }).sort((a, b) => b.titleCount - a.titleCount || b.earnings - a.earnings);
}

/** A season's standings from the swing table, best first, with finish place. */
export function seasonStandings(swings, season) {
  return swings
    .filter(w => w.season === season)
    .map(w => ({ ...w }))
    .sort((a, b) => (b.total ?? 0) - (a.total ?? 0))
    .map((w, i) => ({ ...w, place: i + 1 }));
}

/** The winner of one event doc (history_events): the team with the biggest total. */
export function eventWinner(ev) {
  const teams = (ev?.teams || []).filter(t => num(t.total) !== null);
  if (!teams.length) return null;
  return teams.reduce((a, b) => (b.total > a.total ? b : a));
}
