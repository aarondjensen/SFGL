// Guards the historical-results archive: scripts/history/data/*.json built
// through api/_history.js. These are the failure modes that would otherwise be
// silent — a duplicated team block double-counting a manager, a season landing
// under a key the stats section never reads, or a rebuild drifting away from
// the league's own published totals.
import { readFileSync, readdirSync } from 'node:fs';
import { managerTable, seasonStandings, eventWinner } from '../api/_historyStats.js';
import { buildFieldDocs, buildRecordsDocs, buildLeagueDocs, buildSeasonDocs, MANAGERS, HISTORY_COLLECTIONS, HISTORY_DOC_LIMIT, eventKey, lineKey } from '../api/_history.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') =>
  cond ? (pass++, console.log('  ok   ' + name))
       : (fail++, console.log('  FAIL ' + name + ' ' + extra));

const dir = new URL('./history/data/', import.meta.url);
const files = readdirSync(dir).filter(f => /^\d{4}\.json$/.test(f)).sort();
check('2015-2026 all present', files.length === 12 && files[0] === '2015.json' && files.at(-1) === '2026.json');

// What the league itself published as each year's winner (the Records workbook
// for 2015-2022; the app's own standings after). A rebuild that picks a
// different champion is wrong however plausible its numbers look. Tolerance is
// the largest gap seen from round-leader bonuses the rebuild cannot know were
// forfeited (a mulligan'd player's bonus), one 3-round bonus at 2024+ rates.
const PUBLISHED = {
  2015: ['Aaron Jensen', 25315634], 2016: ['TJ Crawforth', 23051344], 2017: ['Dave Lutz', 26752046],
  2019: ['Michael Hershfield', 25614951], 2020: ['Josh Fano', 22641613], 2021: ['Josh Fano', 29922953],
  2022: ['TJ Crawforth', 43383366], 2023: ['Aaron Jensen', 59479789], 2024: ['Michael Hershfield', 55561494],
  2025: ['TJ Crawforth', 56805234], 2026: ['Michael Hershfield', 52910285],
  2018: ['Dave Lutz', 28691083], // Match Play from hand-sourced payouts; within tolerance
};
const ids = new Set();
for (const f of files) {
  const data = JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
  const y = data.season;
  const b = buildSeasonDocs(data);

  check(`${y}: five managers in the standings`, b.seasonDoc.data.standings.length === MANAGERS.length);
  check(`${y}: every team maps to a known manager`, b.events.every(e => e.data.teams.every(t => t.managerId)));
  check(`${y}: one block per franchise per event`, b.events.every(e => new Set(e.data.teams.map(t => t.managerId)).size === e.data.teams.length));

  const keys = [...b.events.map(e => e.id), ...b.lines.map(l => l.id)];
  check(`${y}: document ids are unique`, new Set(keys).size === keys.length);
  keys.forEach(k => { if (ids.has(k)) fail++; ids.add(k); });
  check(`${y}: ids follow the shared key builders`, b.events[0].id === eventKey(y, 0) && b.lines[0].id.startsWith(eventKey(y, 0)));
  check(`${y}: documents fit under the size limit`, [...b.events, ...b.lines, b.seasonDoc].every(d => JSON.stringify(d.data).length < HISTORY_DOC_LIMIT));

  const pub = PUBLISHED[y];
  if (pub) {
    const top = b.seasonDoc.data.standings[0];
    check(`${y}: champion is ${pub[0]}`, top.manager === pub[0], `got ${top.manager}`);
    check(`${y}: champion total within $65k of published`, Math.abs(top.total - pub[1]) <= 65000, `got ${top.total} vs ${pub[1]}`);
  }
  // A line's id must be derivable from its own fields, so a reader can build the key.
  const l = b.lines[5];
  check(`${y}: line id derivable from fields`, l.id === lineKey(y, l.data.eventIndex - 1, l.data.managerId, { espnId: l.data.playerId, name: l.data.sheetName }));
}
// ── rosters / draft / transactions ───────────────────────────────────────────
const leagueDir = new URL('./history/league/', import.meta.url);
for (const f of readdirSync(leagueDir).filter(n => /^\d{4}\.json$/.test(n)).sort()) {
  const d = JSON.parse(readFileSync(new URL(f, leagueDir), 'utf8'));
  const b = buildLeagueDocs(d);
  const all = [...b.rosters, ...b.drafts, ...b.transactions];
  check(`${d.season} league: ids unique per collection`, [b.rosters, b.drafts, b.transactions].every(c => new Set(c.map(x => x.id)).size === c.length));
  check(`${d.season} league: five rosters, each with a manager`, b.rosters.length === 5 && b.rosters.every(r => r.data.managerId));
  check(`${d.season} league: ten-plus draft picks per team, every pick has a manager`, b.drafts.length >= 50 && b.drafts.every(p => p.data.managerId));
  check(`${d.season} league: every transaction has a manager`, b.transactions.every(t => t.data.managerId));
  check(`${d.season} league: docs fit under the size limit`, all.every(x => JSON.stringify(x.data).length < HISTORY_DOC_LIMIT));
  // no credentials ever ride along from the Rosters tabs' row 1
  check(`${d.season} league: no credential text`, !/password|username/i.test(JSON.stringify(d)));
}
// ── the league's published record book ───────────────────────────────────────
const rec = JSON.parse(readFileSync(new URL('./history/records.json', import.meta.url), 'utf8'));
const rb = buildRecordsDocs(rec);
check('record book covers 2011-2026', rb.records.length === 16 && rb.records[0].id === '2011' && rb.records.at(-1).id === '2026');
check('every champion has a manager', rb.records.every(r => r.data.champion.managerId));
check('swing rows carry a manager', rb.swings.every(w => w.data.managerId));
check('swing ids unique', new Set(rb.swings.map(w => w.id)).size === rb.swings.length);
for (const r of rb.records) {
  const sw = rb.swings.filter(w => w.data.season === Number(r.id));
  if (!sw.length) continue;
  check(`${r.id}: four swings sum to the published team total`, sw.every(w => Math.abs(w.data.west + w.data.spring + w.data.summer + w.data.fall - w.data.total) < 5));
  const top = sw.reduce((a, b) => (b.data.total > a.data.total ? b : a));
  check(`${r.id}: champion is the top swing total`, top.data.managerId === r.data.champion.managerId);
}
// The rebuild is judged against the league's own swing totals. The tolerance is
// a handful of round-leader bonuses (mulligan forfeits the lineup tabs don't
// show). 2018's Match Play comes from hand-sourced payouts (manual-results.json).
// Known: the Swings tab's 2015 Josh Fano row is exactly $1,000,000 under both
// the 2015 workbook's event totals and an independent ESPN rebuild (16.00M
// before match play, whose sheet value adds ~0.32M). A typo in one swing cell.
const PUBLISHED_TYPOS = new Set(['2015-josh-fano']);
for (const w of rb.swings) {
  const y = w.data.season;
  if (y < 2015 || PUBLISHED_TYPOS.has(w.id)) continue;
  const built = buildSeasonDocs(JSON.parse(readFileSync(new URL(`${y}.json`, dir), 'utf8'))).seasonDoc.data.standings.find(s => s.managerId === w.data.managerId);
  check(`${y} ${w.data.manager}: rebuild within $130k of published`, built && Math.abs(built.total - w.data.total) <= 130000, `${built?.total} vs ${w.data.total}`);
}
// Firestore rejects `undefined` anywhere in a document; a hand-sourced event has
// no dates, purse, score or rounds, which is exactly how an import batch died.
const hasUndefined = v => v === undefined || (v && typeof v === 'object' && Object.values(v).some(hasUndefined));
const manual = JSON.parse(readFileSync(new URL('./history/manual-results.json', import.meta.url), 'utf8'));
const fd = buildFieldDocs({ season: 2018, events: manual.map(m => ({ id: m.espnEventId, name: m.name, field: m.field })) });
check('hand-sourced field docs contain no undefined', fd.length === manual.length && !fd.some(d => hasUndefined(d.data)));
// ── the Stats page's arithmetic ──────────────────────────────────────────────
const recDocs = rb.records.map(r => r.data), swDocs = rb.swings.map(w => w.data);
const mt = managerTable(recDocs, swDocs);
const titlesOf = n => mt.find(m => m.manager === n).titles.join(',');
check('titles: Michael 2011,2014,2019,2024,2026', titlesOf('Michael Hershfield') === '2011,2014,2019,2024,2026');
check('titles: Josh 2012,2013,2020,2021', titlesOf('Josh Fano') === '2012,2013,2020,2021');
check('titles: TJ 2016,2022,2025', titlesOf('TJ Crawforth') === '2016,2022,2025');
check('titles: Aaron 2015,2023', titlesOf('Aaron Jensen') === '2015,2023');
check('titles: Dave 2017,2018', titlesOf('Dave Lutz') === '2017,2018');
check('every season has exactly one champion across managers', mt.reduce((n, m) => n + m.titleCount, 0) === 16);
check('manager table is ranked by titles', mt.every((m, i) => i === 0 || mt[i - 1].titleCount >= m.titleCount));
check('2025 standings: TJ first', seasonStandings(swDocs, 2025)[0].manager === 'TJ Crawforth');
const ev25 = buildSeasonDocs(JSON.parse(readFileSync(new URL('2025.json', dir), 'utf8'))).events[0].data;
check('eventWinner picks the biggest team total', eventWinner(ev25).total === Math.max(...ev25.teams.map(t => t.total ?? 0)));
check('collection names are history_-prefixed (isolated from live data)', Object.values(HISTORY_COLLECTIONS).every(c => c.startsWith('history_')));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
