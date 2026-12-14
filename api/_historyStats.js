// api/_historyStats.js — the arithmetic behind the Stats page, kept out of the
// component so it can be tested and so the browser and any future cron/export
// agree on what a "title" or an "average finish" is. Shared module (see
// api/_league.js for why it lives under api/).
//
// Inputs are the documents api/_history.js defines: history_records and
// history_swings. These are the league's PUBLISHED numbers, so the table below
// reports them as published rather than recomputing from lines.

import { MANAGERS } from './_history.js';
import { NameSet, namesMatch, nameKey } from './_playerNames.js';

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

// ============================================================================
// Player explorer, manager detail, drafts & transactions
// ----------------------------------------------------------------------------
// Everything below is pure so scripts/test-history.mjs can run it over the
// committed JSON. Inputs are the docs api/_history.js defines.
// ============================================================================


/**
 * Source rows known to be wrong in the league's own published workbook, keyed
 * like a history_swings doc id. They are shown AS PUBLISHED (the record book is
 * never "fixed" silently) and the UI footnotes any total or comparison that
 * rests on one. scripts/test-history.mjs reads this to exempt the same rows
 * from the rebuild-vs-published check, so the two cannot drift.
 */
export const SWING_QUIRKS = {
  '2015-josh-fano': {
    season: 2015, managerId: 'josh-fano', delta: -1_000_000,
    note: 'The published Swings tab is exactly $1,000,000 below the 2015 season workbook and an ESPN rebuild (a typo in the source). Shown as published.',
  },
};
export const quirkFor = (season, managerId) => SWING_QUIRKS[`${season}-${managerId}`] ?? null;

/** "T34" / "34" → 34; "-", null, "CUT" → null. */
export const finishRank = pos => {
  const m = /^T?(\d+)$/.exec(String(pos ?? '').trim());
  return m ? Number(m[1]) : null;
};

// A lineup slot whose golfer was not in the field earned nothing and did not
// play; it is a "start" on the sheet but not a round of golf.
const played = l => l.status !== 'not-in-field';
const isCut = l => l.status === 'STATUS_CUT' || l.status === 'STATUS_MDF';

const blank = () => ({ starts: 0, played: 0, cuts: 0, wins: 0, top10: 0, forfeits: 0, earnings: 0, bonus: 0, value: 0, seasons: new Set() });
function add(t, l) {
  t.starts += 1;
  if (played(l)) t.played += 1;
  if (isCut(l)) t.cuts += 1;
  const r = finishRank(l.pos);
  if (r === 1) t.wins += 1;
  if (r !== null && r <= 10) t.top10 += 1;
  if (l.teamForfeit) t.forfeits += 1;
  t.earnings += num(l.earnings) ?? 0;
  t.bonus += num(l.bonusTotal) ?? 0;
  t.value += num(l.value) ?? 0;
  t.seasons.add(l.season);
}
const done = t => ({ ...t, seasons: [...t.seasons].sort((a, b) => a - b) });

/**
 * Career line over a set of history_lines docs, plus the same line per manager
 * ("pair" = this golfer for this manager). Group by manager id, never by team
 * label: a team's name changes every year or two.
 */
export function playerCareer(lines) {
  const total = blank();
  const byManager = new Map();
  for (const l of lines) {
    add(total, l);
    const key = l.managerId ?? l.manager ?? '?';
    if (!byManager.has(key)) byManager.set(key, { managerId: l.managerId, manager: l.manager, t: blank() });
    add(byManager.get(key).t, l);
  }
  return {
    total: done(total),
    pairs: [...byManager.values()].map(p => ({ managerId: p.managerId, manager: p.manager, ...done(p.t) }))
      .sort((a, b) => b.starts - a.starts || b.value - a.value),
  };
}

/** Every start, newest season first and in event order within it. */
export function startsTimeline(lines) {
  return [...lines].sort((a, b) => b.season - a.season || b.eventIndex - a.eventIndex);
}

/**
 * A manager's golfers ranked by starts then value. A line the importer could not
 * place (playerId null) is grouped through a NameMap-backed NameSet on the raw
 * name instead, so one golfer's two spellings do not become two favourites and
 * two golfers are never merged by a string compare.
 */
export function favouriteGolfers(lines, limit = 10) {
  const groups = [];
  const byId = new Map();
  const unplaced = lines.filter(l => !l.playerId);
  const idless = new NameSet(unplaced.map(l => l.player ?? l.sheetName));
  const idlessGroups = new Map();
  for (const l of lines) {
    let g;
    if (l.playerId) {
      g = byId.get(l.playerId);
      if (!g) { g = { playerId: l.playerId, name: l.player, t: blank() }; byId.set(l.playerId, g); groups.push(g); }
    } else {
      const canonical = idless.resolve(l.player ?? l.sheetName);
      g = idlessGroups.get(canonical);
      if (!g) { g = { playerId: null, name: canonical, t: blank() }; idlessGroups.set(canonical, g); groups.push(g); }
    }
    add(g.t, l);
  }
  return groups.map(g => ({ playerId: g.playerId, name: g.name, ...done(g.t) }))
    .sort((a, b) => b.starts - a.starts || b.value - a.value).slice(0, limit);
}

/**
 * Find golfers in history_players by what a person types.
 *
 * IDENTITY is decided only by namesMatch (nicknames, diacritics, "K.H. Lee"
 * spellings all resolve to the same golfer, in either direction), and those
 * hits rank first. The prefix pass beneath it is TYPEAHEAD, not identity: it
 * lets "scheff" or "ludvig ab" surface candidates while the name is still being
 * typed, and it never merges two players. Ties break by most seasons played.
 */
export function searchPlayers(players, query, limit = 12) {
  const q = String(query ?? '').trim();
  if (q.length < 2) return [];
  const qTokens = nameKey(q).split(' ').filter(Boolean);
  const hits = [];
  for (const p of players) {
    if (namesMatch(q, p.name)) { hits.push({ p, rank: 0 }); continue; }
    const tokens = nameKey(p.name).split(' ');
    // Every typed token must start some name token, and no two typed tokens may
    // claim the same one ("sc sc" must not match "Scott" once).
    const free = [...tokens];
    const ok = qTokens.length > 0 && qTokens.every(qt => {
      const i = free.findIndex(t => t.startsWith(qt));
      if (i < 0) return false;
      free.splice(i, 1);
      return true;
    });
    if (ok) hits.push({ p, rank: 1 });
  }
  return hits
    .sort((a, b) => a.rank - b.rank || (b.p.seasons?.length ?? 0) - (a.p.seasons?.length ?? 0) || String(a.p.name).localeCompare(String(b.p.name)))
    .slice(0, limit).map(h => h.p);
}

/** Distinct raw spellings seen for a golfer (a Set dedupes strings; no name is compared). */
export function spellings(lines, espnName) {
  const s = new Set([espnName, ...lines.map(l => l.sheetName).filter(Boolean)]);
  return [...s];
}

const eventName = ev => ev.espn?.name ?? ev.tab;

/**
 * Everything on one manager's page that comes from the record book, swings and
 * event totals. `events` is every history_events doc (2015+).
 *
 *   seasons  one row per record-book year (2011+), newest first. 2011-12 carry
 *            only the published finish and wins; 2013+ add the swing splits.
 *   best/worst  event totals; a forfeited or empty week is a legitimate worst.
 *   h2h      against each other manager, by season (swing totals, 2013+) and by
 *            event (head-to-head totals within the same tournament, 2015+).
 */
export function managerProfile(managerId, records, swings, events) {
  const me = MANAGERS.find(m => m.id === managerId);
  const seasons = [...records].sort((a, b) => b.season - a.season).map(r => {
    const sw = swings.find(w => w.season === r.season && w.managerId === managerId);
    const rec = (r.managers || []).find(x => x.managerId === managerId) || {};
    const place = sw ? seasonStandings(swings, r.season).find(w => w.managerId === managerId).place : null;
    return {
      season: r.season,
      teamLabel: sw?.teamLabel ?? (r.champion?.managerId === managerId ? r.champion.teamLabel : null),
      total: sw ? num(sw.total) : (r.champion?.managerId === managerId ? num(r.champion.total) : null),
      place: place ?? num(rec.finish), finish: num(rec.finish),
      west: sw?.west ?? null, spring: sw?.spring ?? null, summer: sw?.summer ?? null, fall: sw?.fall ?? null,
      eventWins: num(rec.eventWins), nonStartWins: num(rec.nonStartWins),
      champion: r.champion?.managerId === managerId,
      quirk: quirkFor(r.season, managerId),
    };
  });

  const mine = [];
  for (const ev of events) {
    const t = (ev.teams || []).find(x => x.managerId === managerId);
    if (t && num(t.total) !== null) mine.push({ season: ev.season, eventId: ev.id, name: eventName(ev), major: !!ev.major, total: t.total, forfeit: !!t.forfeit });
  }
  const best = [...mine].sort((a, b) => b.total - a.total).slice(0, 5);
  const worst = [...mine].sort((a, b) => a.total - b.total).slice(0, 5);

  const h2h = MANAGERS.filter(m => m.id !== managerId).map(o => {
    const seasonRec = { w: 0, l: 0, t: 0 };
    let quirk = false;
    for (const r of records) {
      const a = swings.find(w => w.season === r.season && w.managerId === managerId);
      const b = swings.find(w => w.season === r.season && w.managerId === o.id);
      if (!a || !b || num(a.total) === null || num(b.total) === null) continue;
      if (quirkFor(r.season, managerId) || quirkFor(r.season, o.id)) quirk = true;
      if (a.total > b.total) seasonRec.w++; else if (a.total < b.total) seasonRec.l++; else seasonRec.t++;
    }
    const eventRec = { w: 0, l: 0, t: 0 };
    for (const ev of events) {
      const a = (ev.teams || []).find(x => x.managerId === managerId);
      const b = (ev.teams || []).find(x => x.managerId === o.id);
      if (!a || !b || num(a.total) === null || num(b.total) === null) continue;
      if (a.total > b.total) eventRec.w++; else if (a.total < b.total) eventRec.l++; else eventRec.t++;
    }
    return { managerId: o.id, manager: o.name, seasons: seasonRec, events: eventRec, quirk };
  });

  return { managerId, manager: me?.name ?? managerId, seasons, best, worst, h2h, eventsCounted: mine.length };
}

/**
 * A season's draft as rounds of picks. `ordered` is false when no pick has an
 * overall number (2020's grid draft): the board then shows round and manager
 * only, in stored order, and says so rather than implying a pick order.
 */
export function draftBoard(picks) {
  const ordered = picks.length > 0 && picks.every(p => p.overall != null);
  const sorted = [...picks].sort((a, b) =>
    (a.round - b.round) || (ordered ? a.overall - b.overall : (a.index ?? 0) - (b.index ?? 0)));
  const rounds = [];
  for (const p of sorted) {
    let r = rounds.at(-1);
    if (!r || r.round !== p.round) { r = { round: p.round, picks: [] }; rounds.push(r); }
    r.picks.push(p);
  }
  return { ordered, rounds, keepers: picks.filter(p => p.keeper).length };
}

/** Final rosters, in manager order, keepers (by stars) first. */
export function rosterRows(rosters) {
  const order = new Map(MANAGERS.map((m, i) => [m.id, i]));
  return [...rosters].sort((a, b) => (order.get(a.managerId) ?? 99) - (order.get(b.managerId) ?? 99)).map(r => ({
    ...r,
    players: [...(r.players || [])].sort((a, b) => (b.keeper ?? 0) - (a.keeper ?? 0)),
    hasStarts: (r.players || []).some(p => Array.isArray(p.starts)),
  }));
}

/** Transaction log in order, with fees and a per-manager tally. */
export function transactionLog(transactions) {
  const rows = [...transactions].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const byManager = new Map(MANAGERS.map(m => [m.id, { managerId: m.id, manager: m.name, moves: 0, fees: 0 }]));
  for (const t of rows) {
    const m = byManager.get(t.managerId);
    if (m) { m.moves += 1; m.fees += num(t.fee) ?? 0; }
  }
  // Some fees are fractional (e.g. 6.8333), so totals are rounded to cents for display.
  const cents = n => Math.round(n * 100) / 100;
  return {
    rows,
    byManager: [...byManager.values()].filter(m => m.moves > 0).map(m => ({ ...m, fees: cents(m.fees) })),
    totalFees: cents(rows.reduce((n, t) => n + (num(t.fee) ?? 0), 0)),
  };
}
