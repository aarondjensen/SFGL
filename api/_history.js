// api/_history.js — layout and builders for the historical-results database.
// ============================================================================
// SHARED BY BOTH DEPLOY TARGETS, and by scripts/ (see api/_league.js for why a
// shared module has to sit under api/). Today the only writer is
// scripts/import-history.mjs; the stats section, when it exists, reads the same
// collections through these same keys.
//
// WHY A NAMESPACE OF ITS OWN
// --------------------------
// Everything here lives in `history_*` collections, apart from the live league
// (`teams`, `sfgl_data`, ...). The archive is rebuilt data — sheet values
// where a workbook still has them, ESPN full-field results where the workbook's
// IMPORTHTML formulas decayed to #N/A — and a rebuild must never be able to
// overwrite what the app is running on. Re-running the import replaces
// history_* documents wholesale; nothing else is touched.
//
// WHAT IS STORED
// --------------
//   history_seasons/{year}            standings, provenance, data-quality notes
//   history_events/{year}-{nn}        one per tournament: ESPN identity, flags,
//                                     and each team's total
//   history_lines/{year}-{nn}-{team}-{player}
//                                     one per player a team started in an event.
//                                     Flat on purpose: "every start by Scheffler",
//                                     "Aaron's earnings by year" are single-
//                                     collection queries with no joins.
//   history_players/{espnId}          identity: the stable id the lines carry
//   history_rosters/{year}-{manager}  the season's final roster, with keeper stars
//                                     and each player's "x of y" starts
//   history_drafts/{year}-{nnn}       one per pick (2020's grid draft has no
//                                     overall order: keyed by round + manager)
//   history_transactions/{year}-{nnn} one per add/drop, with the fee charged
//   history_records/{year}            the league's own record book for the year:
//                                     champion, winning total and margin, and
//                                     per-manager event wins / non-start wins /
//                                     final finish. 2011-2014 exist ONLY here —
//                                     no workbook for those years survives.
//   history_swings/{year}-{manager}   earnings per swing (West/Spring/Summer/
//                                     Fall), as the Records workbook published them
//   history_field/{year}-{espnEventId}  full-field results (optional; needs the
//                                     ESPN fetch), for league-vs-field stats
//
// PLAYER IDENTITY is the ESPN athlete id, never a normalised name. Names in the
// old sheets carry typos and nicknames; scripts/history/name-fixes.mjs maps
// those onto ESPN's spelling through the shared NameMap, and a line that still
// cannot be placed is stored with `playerId: null` and its raw name rather than
// guessed at. Nothing in here compares names with ===.
// ============================================================================

export const HISTORY_COLLECTIONS = {
  seasons: 'history_seasons',
  events: 'history_events',
  lines: 'history_lines',
  players: 'history_players',
  field: 'history_field',
  rosters: 'history_rosters',
  drafts: 'history_drafts',
  transactions: 'history_transactions',
  records: 'history_records',
  swings: 'history_swings',
};

// Firestore caps a document at 1 MiB; refuse early with a message that names
// the document (Firestore's own error names nothing).
export const HISTORY_DOC_LIMIT = 900_000;

// The managers are the constant; team labels churn every year or two.
export const MANAGERS = [
  { id: 'aaron-jensen', name: 'Aaron Jensen' },
  { id: 'michael-hershfield', name: 'Michael Hershfield' },
  { id: 'tj-crawforth', name: 'TJ Crawforth' },
  { id: 'josh-fano', name: 'Josh Fano' },
  { id: 'dave-lutz', name: 'Dave Lutz' },
];

const MANAGER_BY_NAME = new Map(MANAGERS.map(m => [m.name, m.id]));
export const managerId = name => MANAGER_BY_NAME.get(name) ?? null;

// Key fragment from free text. Used only to BUILD document ids — identity is
// never decided by comparing these.
export const slug = s => String(s ?? '')
  .normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x';

const pad2 = n => String(n).padStart(2, '0');
export const eventKey = (season, index) => `${season}-${pad2(index + 1)}`;
export const playerKey = line => (line.espnId ? String(line.espnId) : `n-${slug(line.name)}`);
export const lineKey = (season, index, managerSlug, line) =>
  `${eventKey(season, index)}-${managerSlug}-${playerKey(line)}`;
export const fieldKey = (season, espnEventId) => `${season}-${espnEventId}`;

const round2 = n => Math.round(n * 100) / 100;

/**
 * Turn one season's reconstructed data file (scripts/history/data/<year>.json)
 * into the documents to write. Pure: no I/O, so a test can run it.
 *
 * Returns { season, events, lines, players } as arrays of { id, data }.
 */
export function buildSeasonDocs(data) {
  const season = Number(data.season);
  const events = [];
  const lines = [];
  const players = new Map();
  const standing = new Map(MANAGERS.map(m => [m.name, { managerId: m.id, manager: m.name, total: 0, eventWins: 0, events: 0, labels: new Set() }]));

  data.events.forEach((ev, index) => {
    const eid = eventKey(season, index);
    const teams = [];
    let best = null;
    for (const t of ev.teams) {
      const mid = managerId(t.manager);
      const msl = mid ?? slug(t.label);
      teams.push({
        managerId: mid, manager: t.manager, label: t.label,
        total: t.final ?? null, source: t.source,
        forfeit: t.forfeit ?? null, disagrees: !!t.disagrees,
      });
      const s = standing.get(t.manager);
      if (s) { s.labels.add(t.label); if (t.final != null) { s.total += t.final; s.events += 1; } }
      if (t.final != null && (!best || t.final > best.final)) best = t;
      for (const l of t.lines) {
        const pk = playerKey(l);
        const value = l.sheet ?? l.rebuilt ?? null;
        lines.push({
          id: lineKey(season, index, msl, l),
          data: {
            season, eventIndex: index + 1, eventId: eid, espnEventId: ev.espn?.id ?? null,
            tab: ev.tab, major: !!ev.major,
            managerId: mid, manager: t.manager, teamLabel: t.label,
            playerId: l.espnId ? String(l.espnId) : null, player: l.espnName ?? l.name, sheetName: l.name,
            pos: l.pos ?? null, status: l.status ?? null,
            earnings: l.earnings ?? null,
            bonus: l.bonus ?? null, bonusTotal: l.bonusTotal ?? null,
            value, valueSource: l.sheet != null ? 'sheet' : (l.rebuilt != null ? 'espn' : 'none'),
            teamForfeit: t.forfeit ?? null,
          },
        });
        if (l.espnId && !players.has(pk)) players.set(pk, { id: pk, data: { espnId: pk, name: l.espnName ?? l.name, seasons: [season] } });
        else if (l.espnId && !players.get(pk).data.seasons.includes(season)) players.get(pk).data.seasons.push(season);
      }
    }
    if (best) standing.get(best.manager) && (standing.get(best.manager).eventWins += 1);
    events.push({
      id: eid,
      data: {
        season, index: index + 1, tab: ev.tab, espn: ev.espn ?? null, major: !!ev.major,
        flags: ev.flags ?? [], status: ev.status, teams,
      },
    });
  });

  const table = [...standing.values()]
    .filter(s => s.events > 0)
    .map(s => ({ ...s, total: round2(s.total), labels: [...s.labels] }))
    .sort((a, b) => b.total - a.total)
    .map((s, i) => ({ ...s, position: i + 1 }));

  const season_doc = {
    id: String(season),
    data: {
      season, standings: table, eventCount: events.length,
      unresolvedNames: data.unresolved ?? [],
      sources: {
        sheet: events.reduce((n, e) => n + e.data.teams.filter(t => t.source === 'sheet').length, 0),
        espn: events.reduce((n, e) => n + e.data.teams.filter(t => t.source === 'espn').length, 0),
        none: events.reduce((n, e) => n + e.data.teams.filter(t => t.source === 'none').length, 0),
      },
    },
  };
  return { season, seasonDoc: season_doc, events, lines, players: [...players.values()] };
}

/** Full-field documents for one ESPN season file ({season, events[]}). */
export function buildFieldDocs(espn, wanted) {
  const season = Number(espn.season);
  const want = wanted ? new Set(wanted.map(String)) : null;
  const docs = [];
  for (const ev of espn.events) {
    if (!ev.field?.length) continue;
    if (want && !want.has(String(ev.id))) continue;
    docs.push({
      id: fieldKey(season, ev.id),
      data: {
        season, espnEventId: String(ev.id), name: ev.name ?? null, start: ev.start ?? null, end: ev.end ?? null, purse: ev.purse ?? null,
        // Every field coalesced to null: hand-sourced results have no score or
        // rounds, and Firestore rejects `undefined` (it killed an import batch).
        field: ev.field.map(f => ({
          id: f.id ?? null, name: f.name ?? null, pos: f.pos ?? null, status: f.status ?? null, amateur: !!f.amateur,
          earnings: f.earnings ?? 0, score: f.score ?? null, rounds: (f.rounds || []).map(r => r.v ?? null),
        })),
      },
    });
  }
  return docs;
}

/**
 * Rosters, draft picks and transactions for one season, from
 * scripts/history/league/<year>.json. Pure, like buildSeasonDocs.
 * Returns { rosters, drafts, transactions } as arrays of { id, data }.
 */
export function buildLeagueDocs(data) {
  const season = Number(data.season);
  const rosters = data.rosters.map(r => ({
    id: `${season}-${r.managerId ?? slug(r.label)}`,
    data: { season, managerId: r.managerId, manager: r.manager, teamLabel: r.label, players: r.players },
  }));
  const drafts = (data.draft || []).map((p, i) => ({
    id: p.overall != null ? `${season}-${String(p.overall).padStart(3, '0')}` : `${season}-r${pad2(p.round)}-${p.managerId ?? slug(p.team)}`,
    data: { season, index: i + 1, ...p },
  }));
  const transactions = data.transactions.map((t, i) => ({
    id: `${season}-${String(i + 1).padStart(3, '0')}`,
    data: { season, ...t },
  }));
  return { rosters, drafts, transactions };
}

/**
 * The league's published record book (scripts/history/records.json, from the
 * Records workbook): champions 2011-2026, wins / non-start wins / finish tables,
 * and swing totals 2013-2026. These are the league's own numbers, so they are
 * stored as published and never recomputed — the reconstructed seasons are
 * checked AGAINST them (scripts/test-history.mjs), not the other way round.
 * Returns { records, swings } as arrays of { id, data }.
 */
export function buildRecordsDocs(rec) {
  const seasons = new Set(rec.champions.map(c => c.season));
  const records = [...seasons].sort().map(season => {
    const c = rec.champions.find(x => x.season === season);
    const y = String(season);
    return {
      id: String(season),
      data: {
        season,
        champion: { managerId: managerId(c.manager), manager: c.manager, teamLabel: c.label, total: c.total, margin: c.margin },
        managers: MANAGERS.map(m => ({
          managerId: m.id, manager: m.name,
          eventWins: rec.wins?.[m.name]?.[y] ?? null,
          nonStartWins: rec.nonStartWins?.[m.name]?.[y] ?? null,
          finish: rec.finish?.[m.name]?.[y] ?? null,
        })),
      },
    };
  });
  const swings = rec.swings.map(w => ({
    id: `${w.season}-${managerId(w.manager) ?? slug(w.team)}`,
    data: {
      season: w.season, managerId: managerId(w.manager), manager: w.manager, teamLabel: w.team,
      tournaments: w.tournaments ?? null, west: w.west, spring: w.spring, summer: w.summer, fall: w.fall, total: w.total,
    },
  }));
  return { records, swings };
}
