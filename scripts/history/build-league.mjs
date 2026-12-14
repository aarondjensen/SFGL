#!/usr/bin/env node
// Turn extract_league.py output into scripts/history/league/<year>.json:
// rosters, draft and transactions with manager ids and ESPN player ids.
//
//   node scripts/history/build-league.mjs <leagueDir> <espnDir> <years...>
//
// Player ids come from that season's ESPN fields through the shared NameMap
// (aliases and diacritics resolved there; an ambiguous name is dropped, never
// guessed). A name no event field carries — a keeper who never teed it up that
// year — keeps playerId null and its sheet spelling.
import fs from 'node:fs';
import { NameMap } from '../../api/_playerNames.js';
import { managerId, MANAGERS } from '../../api/_history.js';
import { SHEET_NAME_FIXES } from './name-fixes.mjs';

const [leagueDir, espnDir, ...years] = process.argv.slice(2);
const outDir = new URL('./league/', import.meta.url).pathname;

// Draft tabs label picks by a short team code (or, 2015-16 and 2020, by a
// surname). The manager is what is stable, so map each to one.
const CODE_TO_MANAGER = {
  DRC: 'TJ Crawforth', TJ: 'TJ Crawforth',
  DB: 'Michael Hershfield', HERSH: 'Michael Hershfield', HERSHEY: 'Michael Hershfield',
  AJ: 'Aaron Jensen', 'W#1': 'Aaron Jensen', JENSEN: 'Aaron Jensen',
  NC: 'Dave Lutz', TXBDR: 'Dave Lutz', LUTZ: 'Dave Lutz', POPS: 'Dave Lutz', CTTP: 'Dave Lutz', M12: 'Dave Lutz',
  YFS: 'Josh Fano', GTB: 'Josh Fano', NUBS: 'Josh Fano', TW: 'Josh Fano', TF: 'Josh Fano', IB: 'Josh Fano',
  IWB: 'Josh Fano', HH: 'Josh Fano', SSE: 'Josh Fano', FANO: 'Josh Fano', JOSH: 'Josh Fano',
};
const fixes = new NameMap(SHEET_NAME_FIXES);

for (const y of years) {
  const L = JSON.parse(fs.readFileSync(`${leagueDir}/${y}.league.json`));
  const ef = `${espnDir}/${y}.json`;
  const ids = [];
  if (fs.existsSync(ef)) {
    const seen = new Set();
    for (const ev of JSON.parse(fs.readFileSync(ef)).events) for (const f of ev.field) {
      if (f.id && f.name && !seen.has(f.id)) { seen.add(f.id); ids.push([f.name, String(f.id)]); }
    }
  }
  const idOf = new NameMap(ids);
  const pid = name => (name ? (idOf.get(fixes.get(name) ?? name) ?? null) : null);
  const problems = [];

  const rosters = L.rosters.map(r => ({
    managerId: managerId(r.manager), manager: r.manager, label: r.label,
    players: r.players.map(p => ({ name: p.name, playerId: pid(p.name), keeper: p.keeper, starts: p.starts })),
  }));
  const draft = (L.draft || []).map(p => {
    const m = CODE_TO_MANAGER[String(p.team ?? '').toUpperCase()];
    if (!m) problems.push(`draft code ${p.team}`);
    return { overall: p.overall, round: p.round, managerId: m ? managerId(m) : null, team: p.team, name: p.name, playerId: pid(p.name), keeper: p.keeper };
  });
  const transactions = L.transactions.map(t => ({
    managerId: managerId(t.manager), manager: t.manager, team: t.team, event: t.event, n: t.n,
    add: t.add, addId: pid(t.add), drop: t.drop, dropId: pid(t.drop), fee: t.fee,
  }));
  const miss = n => n.filter(x => x.playerId === null || x.playerId === undefined).length;
  fs.writeFileSync(`${outDir}${y}.json`, JSON.stringify({ season: Number(y), rosters, draft, transactions }));
  const drafted = draft.length;
  console.log(y, `rosters ${rosters.reduce((n, r) => n + r.players.length, 0)} (${miss(rosters.flatMap(r => r.players))} no id)`,
    `draft ${drafted} (${miss(draft)} no id)`, `tx ${transactions.length} (add no id ${transactions.filter(t => t.add && !t.addId).length})`, problems.length ? [...new Set(problems)] : '');
}
void MANAGERS;
