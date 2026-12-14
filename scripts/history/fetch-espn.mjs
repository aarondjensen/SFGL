#!/usr/bin/env node
// Fetch full-field PGA Tour results from ESPN for each calendar year and write
// one compact JSON per season to <outDir>/<year>.json.
//
//   NODE_USE_ENV_PROXY=1 node scripts/history/fetch-espn.mjs <outDir> [years...]
//
// Why a calendar-year filter: ESPN seasons are wrap-around (the "2018" list
// starts with the fall of 2017) while SFGL seasons are calendar years, so we
// merge dates=Y and dates=Y+1 and keep events that START in year Y (UTC date
// is fine here — PGA events start Thursday, never near a year boundary).
//
// Output is data only; scoring and name matching happen in reconstruct.mjs
// using the shared api/ modules.

import fs from 'node:fs';
import path from 'node:path';

const BASE = 'https://site.api.espn.com/apis/site/v2/sports/golf';
const outDir = process.argv[2];
const years = process.argv.slice(3).map(Number);
if (!outDir) { console.error('usage: fetch-espn.mjs <outDir> [years]'); process.exit(1); }
if (!years.length) for (let y = 2015; y <= 2025; y++) years.push(y);
fs.mkdirSync(outDir, { recursive: true });

async function getJson(url, tries = 4) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
      if (r.status === 404) return null;
    } catch { /* retry */ }
    await new Promise(r => setTimeout(r, 800 * (i + 1)));
  }
  throw new Error(`failed: ${url}`);
}

async function calendar(year) {
  const seen = new Map();
  for (const d of [year, year + 1]) {
    const sb = await getJson(`${BASE}/pga/scoreboard?dates=${d}`);
    for (const c of sb?.leagues?.[0]?.calendar ?? []) {
      if (c.startDate?.startsWith(String(year))) seen.set(c.id, c);
    }
  }
  return [...seen.values()].sort((a, b) => a.startDate.localeCompare(b.startDate));
}

function compact(ev, comp) {
  return {
    id: ev.id, name: ev.name, start: ev.date, end: ev.endDate, purse: ev.purse ?? null,
    field: comp.competitors.map(c => ({
      id: c.athlete?.id ?? null,
      name: c.athlete?.displayName ?? null,
      amateur: !!c.amateur,
      status: c.status?.type?.name ?? null,        // STATUS_FINISH / STATUS_CUT / WD / DQ...
      pos: c.status?.position?.displayName ?? null,
      tie: !!c.status?.position?.isTie,
      order: c.order ?? null,
      score: c.score?.value ?? null,
      earnings: c.earnings ?? 0,
      rounds: (c.linescores ?? []).map(l => ({ r: l.period, v: l.value ?? null, pos: l.currentPosition ?? null, tied: undefined })),
    })),
  };
}

for (const year of years) {
  const cal = await calendar(year);
  const events = [];
  for (const c of cal) {
    const lb = await getJson(`${BASE}/leaderboard?league=pga&event=${c.id}`);
    const ev = lb?.events?.[0];
    const comp = ev?.competitions?.[0];
    if (!comp?.competitors?.length) { events.push({ id: c.id, name: c.label, start: c.startDate, end: c.endDate, field: [], missing: true }); continue; }
    events.push(compact(ev, comp));
  }
  fs.writeFileSync(path.join(outDir, `${year}.json`), JSON.stringify({ season: year, events }));
  console.log(year, events.length, 'events;', events.filter(e => !e.field.length).length, 'empty;', events.reduce((n, e) => n + e.field.length, 0), 'rows');
}
