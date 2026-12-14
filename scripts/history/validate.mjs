// Diagnostic: compare ESPN-derived earnings / round-leader flags with the
// values that survive in healthy sheet years. Usage:
//   node scripts/history/validate.mjs <sheetsDir> <espnDir> <years...>
import fs from 'node:fs';
import { fieldMap, matchSeason, leadersAfter } from './lib.mjs';
const [sheetsDir, espnDir, ...ys] = process.argv.slice(2);
for (const y of ys) {
  const S = JSON.parse(fs.readFileSync(`${sheetsDir}/${y}.json`));
  const E = JSON.parse(fs.readFileSync(`${espnDir}/${y}.json`)).events;
  let evs = 0, unmatched = [], used = new Set();
  const c = { rows: 0, noRow: 0, earnOk: 0, earnBad: 0, earnNA: 0, bonOk: 0, bonBad: 0, bonNA: 0 };
  const bad = [];
  const M = matchSeason(S.events, E);
  S.events.forEach((se, i) => {
    const m = M[i];
    if (!m) { unmatched.push(se.tab); return; }
    if (m.total && m.hits < m.total * 0.6 && m.ev.field.length) unmatched.push(`${se.tab}~${m.ev.name}(${m.hits}/${m.total})`);
    evs++;
    const fm = fieldMap(m.ev);
    for (const t of se.teams) for (const p of t.players) {
      if (!p.name) continue; c.rows++;
      const row = fm.get(p.name);
      if (!row) { c.noRow++; continue; }
      const s = p.sheet;
      if (s.earnings?.err || s.earnings == null) c.earnNA++;
      else if (Math.abs(s.earnings - row.earnings) < 1) c.earnOk++;
      else { c.earnBad++; if (bad.length < 12) bad.push(`${se.tab}/${p.name}: sheet ${s.earnings} espn ${row.earnings} (${m.ev.name})`); }
      for (const r of [1, 2, 3]) {
        const v = s['b' + r];
        if (v?.err) { c.bonNA++; continue; }
        const sheetFlag = typeof v === 'number' && v > 0;
        if (sheetFlag === leadersAfter(m.ev, r).has(row)) c.bonOk++; else { c.bonBad++; if (bad.length < 12) bad.push(`${se.tab}/${p.name}: R${r} sheet ${v} espnPos ${row.rounds.find(x=>x.r===r)?.pos}`); }
      }
    }
  });
  console.log(y, JSON.stringify(c), 'events', evs + '/' + S.events.length);
  if (unmatched.length) console.log('  unmatched:', unmatched.join(', '));
  bad.forEach(b => console.log('  ' + b));
}
