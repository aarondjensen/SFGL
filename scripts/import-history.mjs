// scripts/import-history.mjs
// ============================================================================
// Load the reconstructed league history into Firestore (history_* collections;
// layout in api/_history.js).
//
//   node scripts/import-history.mjs                 # dry run, every season
//   node scripts/import-history.mjs 2018 2023       # dry run, some seasons
//   node scripts/import-history.mjs --apply         # write
//   node scripts/import-history.mjs --apply --espn <dir>   # also full-field docs
//
// A DRY RUN unless given --apply, like import-season-archive.mjs. Credentials
// come from scripts/_adminCreds.mjs (FIREBASE_SERVICE_ACCOUNT, or .env.local
// via `vercel env pull`). Firebase Admin bypasses security rules, so nothing in
// firestore.rules has to change to run this; the browser cannot read these
// collections until someone adds a rule for them (read the rules header first).
//
// Re-running is safe: documents are keyed deterministically and overwritten.
// ============================================================================

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { adminDb } from './_adminCreds.mjs';
import { HISTORY_COLLECTIONS as C, HISTORY_DOC_LIMIT, buildSeasonDocs, buildFieldDocs, buildLeagueDocs, buildRecordsDocs } from '../api/_history.js';

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, 'history', 'data');
const leagueDir = join(here, 'history', 'league');
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const espnIdx = args.indexOf('--espn');
const espnDir = espnIdx >= 0 ? args[espnIdx + 1] : null;
const only = args.filter(a => /^\d{4}$/.test(a)).map(Number);

const years = readdirSync(dataDir).filter(f => /^\d{4}\.json$/.test(f)).map(f => Number(f.slice(0, 4)))
  .filter(y => !only.length || only.includes(y)).sort();

const writes = []; // { col, id, data }
const players = new Map();
for (const y of years) {
  const built = buildSeasonDocs(JSON.parse(readFileSync(join(dataDir, `${y}.json`), 'utf8')));
  writes.push({ col: C.seasons, ...built.seasonDoc });
  built.events.forEach(e => writes.push({ col: C.events, ...e }));
  built.lines.forEach(l => writes.push({ col: C.lines, ...l }));
  for (const p of built.players) {
    const prev = players.get(p.id);
    if (prev) prev.data.seasons = [...new Set([...prev.data.seasons, ...p.data.seasons])].sort();
    else players.set(p.id, p);
  }
  const lf = join(leagueDir, `${y}.json`);
  if (existsSync(lf)) {
    const lg = buildLeagueDocs(JSON.parse(readFileSync(lf, 'utf8')));
    lg.rosters.forEach(d => writes.push({ col: C.rosters, ...d }));
    lg.drafts.forEach(d => writes.push({ col: C.drafts, ...d }));
    lg.transactions.forEach(d => writes.push({ col: C.transactions, ...d }));
  }
  if (espnDir) {
    const f = join(espnDir, `${y}.json`);
    if (existsSync(f)) {
      const wanted = built.events.map(e => e.data.espn?.id).filter(Boolean);
      buildFieldDocs(JSON.parse(readFileSync(f, 'utf8')), wanted).forEach(d => writes.push({ col: C.field, ...d }));
    }
  }
}
players.forEach(p => writes.push({ col: C.players, ...p }));

// Hand-sourced full results (events ESPN serves no field for) go in as field docs.
const manual = JSON.parse(readFileSync(join(here, 'history', 'manual-results.json'), 'utf8'));
for (const m of manual.filter(x => !only.length || only.includes(x.season))) {
  buildFieldDocs({ season: m.season, events: [{ id: m.espnEventId, name: m.name, field: m.field.map(f => ({ id: null, amateur: false, rounds: [], ...f })) }] })
    .forEach(d => writes.push({ col: C.field, ...d, data: { ...d.data, source: m.source, note: m.note } }));
}

// The record book spans 2011-2026 whatever seasons were asked for.
if (!only.length) {
  const rb = buildRecordsDocs(JSON.parse(readFileSync(join(here, 'history', 'records.json'), 'utf8')));
  rb.records.forEach(d => writes.push({ col: C.records, ...d }));
  rb.swings.forEach(d => writes.push({ col: C.swings, ...d }));
}

for (const w of writes) {
  const size = Buffer.byteLength(JSON.stringify(w.data));
  if (size > HISTORY_DOC_LIMIT) { console.error(`${w.col}/${w.id}: ${size} bytes exceeds ${HISTORY_DOC_LIMIT}`); process.exit(1); }
}

const byCol = {};
writes.forEach(w => { byCol[w.col] = (byCol[w.col] || 0) + 1; });
console.log(`\n${apply ? 'IMPORTING' : 'DRY RUN —'} seasons ${years.join(', ')}`);
Object.entries(byCol).forEach(([c, n]) => console.log(`  ${c.padEnd(18)} ${n} docs`));
if (!apply) { console.log('\nNothing written. Re-run with --apply.\n'); process.exit(0); }

const db = adminDb();
for (let i = 0; i < writes.length; i += 400) {
  const batch = db.batch();
  for (const w of writes.slice(i, i + 400)) batch.set(db.collection(w.col).doc(w.id), w.data);
  await batch.commit();
  process.stdout.write(`\r  wrote ${Math.min(i + 400, writes.length)}/${writes.length}`);
}
console.log('\nDone.\n');
