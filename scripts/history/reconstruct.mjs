#!/usr/bin/env node
// Rebuild per-event lineup results for a season from ESPN full-field data and
// the lineups that survive in the season workbook. Output: <out>/<year>.json.
//
//   node scripts/history/reconstruct.mjs <sheetsDir> <espnDir> <outDir> <years...>
//
// Value of a player in an event = ESPN earnings + round-leader bonuses
// (10/20/30k; double in majors). A team forfeits its earnings when exactly one
// starter earned money, unless a full lineup was started and that starter won
// (cutRuleForfeit, shared with the live app). Bonuses are kept on a forfeit —
// that is what the 2015-2022 workbooks show (e.g. the 2017 Pebble Beach team
// total of exactly the 20k+30k bonuses).
import fs from 'node:fs';
import { NameMap } from '../../api/_playerNames.js';
import { cutRuleForfeit, DEFAULT_LINEUP_SIZE } from '../../api/_rules.js';
import { fieldMap, matchSeason, leadersAfter } from './lib.mjs';
import { SHEET_NAME_FIXES } from './name-fixes.mjs';

// Results ESPN serves no field for (match play, team events), keyed by ESPN event
// id and hand-sourced with their URL — see manual-results.json.
const MANUAL = JSON.parse(fs.readFileSync(new URL('./manual-results.json', import.meta.url), 'utf8'));

const MAJOR = /masters tournament|u\.?s\.? open|^the open|pga championship/i;
export const isMajor = name => MAJOR.test(name) && !/senior|women|junior|champions tour|zurich/i.test(name);
// Round-leader bonus per round for a regular event. 10/20/30k through 2023
// (the 2023 workbook's own formulas say so); the 2024+ workbooks carry an
// explicit 20/40/60k table on Schedule Data. Majors pay double in both eras,
// which the healthy 2015-2022 sheets confirm.
const regFor = season => (season >= 2024 ? [20000, 40000, 60000] : [10000, 20000, 30000]);

const [sheetsDir, espnDir, outDir, ...years] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const fixes = new NameMap(SHEET_NAME_FIXES);

for (const y of years) {
  const S = JSON.parse(fs.readFileSync(`${sheetsDir}/${y}.json`));
  const E = JSON.parse(fs.readFileSync(`${espnDir}/${y}.json`)).events;
  // Fill empty-field events from the hand-sourced results. Ids come from the
  // same season's other fields through NameMap, so those lines still carry an
  // ESPN athlete id. No rounds => no round-leader bonus, which is right for
  // match play (money only).
  const known = new NameMap([].concat(...E.map(e => e.field.filter(f => f.id && f.name).map(f => [f.name, f.id]))));
  for (const m of MANUAL.filter(m => m.season === Number(y))) {
    const ev = E.find(e => String(e.id) === m.espnEventId);
    if (ev && !ev.field.length) ev.field = m.field.map(f => ({ ...f, id: known.get(f.name) ?? null, amateur: false, rounds: [] }));
  }
  const M = matchSeason(S.events, E);
  const out = { season: Number(y), events: [], unresolved: [], unmatchedTabs: [] };
  S.events.forEach((se, i) => {
    const m = M[i];
    const ev = { tab: se.tab, espn: null, status: 'ok', teams: [] };
    if (!m) { out.unmatchedTabs.push(se.tab); ev.status = 'no-espn-event'; }
    else {
      const e = m.ev;
      ev.espn = { id: e.id, name: e.name, start: e.start, end: e.end, purse: e.purse, fieldSize: e.field.length };
      if (!e.field.length) ev.status = 'no-espn-field';
      else if (MANUAL.some(x => String(x.espnEventId) === String(e.id) && x.season === Number(y))) ev.manual = true; // match play / team events: ESPN serves no competitors
    }
    const major = ev.espn ? isMajor(ev.espn.name) : false;
    const mult = major ? 2 : 1;
    const REG = regFor(Number(y));
    ev.major = major;
    ev.flags = [];
    if (ev.manual) { ev.flags.push('hand-sourced-results'); delete ev.manual; }
    if (ev.status !== 'ok') ev.flags.push(ev.status);
    // From 2019 the Tour Championship is a FedEx staggered start: ESPN's money is
    // real but round-leader bonuses come off scores that began at different
    // handicaps, so the bonus lines there are not comparable to other events.
    if (ev.espn && /tour championship/i.test(ev.espn.name) && Number(y) >= 2019) ev.flags.push('staggered-start');
    const fm = m && m.ev.field.length ? fieldMap(m.ev) : null;
    // A workbook can carry a stray extra copy of a team block (2024 and 2025
    // "Sentry" have a sixth, header-less "Detroit Rock City" left over from the
    // previous season's template). One block per franchise per event: keep the
    // first, note the rest so the drop is visible.
    const seenLabels = new Set();
    for (const t of se.teams) {
      if (seenLabels.has(t.label)) { (ev.flags ||= []).push(`dropped-duplicate-block:${t.label}`); continue; }
      seenLabels.add(t.label);
      const lines = [];
      for (const p of t.players) {
        if (!p.name) continue;
        const line = { name: p.name, sheet: p.sheet.total ?? null };
        if (fm) {
          const lookup = fixes.get(p.name) ?? p.name;
          const row = fm.get(lookup);
          if (!row) { line.status = 'not-in-field'; out.unresolved.push(`${y} ${se.tab}: ${p.name}`); }
          else {
            line.espnId = row.id; line.espnName = row.name; line.pos = row.pos; line.status = row.status;
            line.earnings = row.earnings || 0;
            line.bonus = [1, 2, 3].map(r => (leadersAfter(m.ev, r).has(row) ? REG[r - 1] * mult : 0));
            line.bonusTotal = line.bonus.reduce((a, b) => a + b, 0);
          }
        }
        // The league's own pasted number wins when the sheet still has one; the
        // ESPN rebuild fills in where it decayed to #N/A. Both are kept so a
        // disagreement stays visible instead of being silently resolved.
        const sheetNum = typeof p.sheet.total === 'number' ? p.sheet.total : null;
        line.sheet = sheetNum;
        if (line.earnings != null) line.rebuilt = Math.round((line.earnings + line.bonusTotal) * 100) / 100;
        lines.push(line);
      }
      const team = { label: t.label, manager: t.manager, lines, sheetTotal: t.sheetTotal ?? null };
      if (fm) {
        const starters = lines.filter(l => l.earnings != null).map(l => ({ name: l.name, earnings: l.earnings }));
        const earningsMap = Object.fromEntries(m.ev.field.map(f => [f.id, f.earnings || 0]));
        const forfeit = cutRuleForfeit({ starters, earningsMap, settings: { lineupSize: DEFAULT_LINEUP_SIZE } });
        const earn = lines.reduce((n, l) => n + (l.earnings || 0), 0);
        const bon = lines.reduce((n, l) => n + (l.bonusTotal || 0), 0);
        team.forfeit = !!forfeit;
        team.total = Math.round(((forfeit ? 0 : earn) + bon) * 100) / 100;
      }
      const sheetOk = typeof t.sheetTotal === 'number';
      team.final = sheetOk ? t.sheetTotal : (team.total ?? null);
      team.source = sheetOk ? 'sheet' : (team.total != null ? 'espn' : 'none');
      team.disagrees = sheetOk && team.total != null && Math.abs(t.sheetTotal - team.total) > 2;
      ev.teams.push(team);
    }
    out.events.push(ev);
  });
  fs.writeFileSync(`${outDir}/${y}.json`, JSON.stringify(out));
  // validation vs sheet totals (only meaningful where the sheet is healthy)
  let n = 0, ok = 0; const bad = [];
  for (const ev of out.events) for (const t of ev.teams) {
    if (typeof t.sheetTotal !== 'number' || t.total == null) continue;
    n++; if (Math.abs(t.sheetTotal - t.total) <= 2) ok++; else bad.push(`${ev.tab}/${t.label}: sheet ${t.sheetTotal} mine ${t.total}`);
  }
  console.log(y, `events ${out.events.length}`, `teamTotals match ${ok}/${n}`, `noField ${out.events.filter(e => e.status !== 'ok').length}`, `unresolved ${out.unresolved.length}`);
  if (process.env.VERBOSE) { bad.slice(0, 40).forEach(b => console.log('   ', b)); out.unresolved.forEach(u => console.log('   ?', u)); }
}
