// Shared helpers for the history rebuild: pick the ESPN event for a sheet tab,
// and look a lineup name up in an event's field. Names resolve through the
// shared NameMap (never ===) so aliases and diacritics behave as in the app.
import { NameMap } from '../../api/_playerNames.js';

export function fieldMap(ev) {
  if (!ev._map) ev._map = new NameMap(ev.field.filter(f => f.name).map(f => [f.name, f]));
  return ev._map;
}

// Which ESPN event is this sheet tab? Tab names are abbreviations ("BMW",
// "Waste Mngt"), so the lineups carry most of the signal: the event whose field
// contains the most of the tab's named players wins. A name-token overlap is
// added as a tie-breaker, and the assignment is one-to-one across the season
// (greedy, best score first) so a big field like the Players can't absorb the
// tabs of events whose ESPN field is empty (match play).
const toks = s => (s || '').toLowerCase().replace(/world golf championships/g, 'wgc').replace(/match ?play/g, 'matchplay').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(t => t.length >= 2);
function tokenScore(tab, evName) {
  const a = toks(tab), b = toks(evName);
  if (!a.length) return 0;
  let n = 0;
  for (const t of a) if (b.some(u => u === t || (t.length >= 4 && u.startsWith(t)) || (u.length >= 4 && t.startsWith(u)))) n++;
  return n / a.length;
}

export function matchSeason(sheetEvents, espnEvents) {
  const cands = [];
  sheetEvents.forEach((se, si) => {
    const names = se.teams.flatMap(t => t.players.map(p => p.name)).filter(Boolean);
    espnEvents.forEach((ev, ei) => {
      const hits = ev.field.length ? names.reduce((n, nm) => n + (fieldMap(ev).has(nm) ? 1 : 0), 0) : 0;
      const ts = tokenScore(se.tab, ev.name);
      // An empty ESPN field (match play, team events) carries no lineup signal, so
      // its name must speak for it; otherwise a same-field sibling event wins.
      const score = (names.length ? hits / names.length : 0) + (ev.field.length ? 0.35 : 1.0) * ts;
      cands.push({ si, ei, score, hits, total: names.length, ts });
    });
  });
  cands.sort((a, b) => b.score - a.score);
  const sUsed = new Set(), eUsed = new Set(), out = new Array(sheetEvents.length).fill(null);
  for (const c of cands) {
    if (sUsed.has(c.si) || eUsed.has(c.ei) || c.score < 0.3) continue;
    sUsed.add(c.si); eUsed.add(c.ei);
    out[c.si] = { ev: espnEvents[c.ei], ...c };
  }
  return out;
}

// Round leader after round r (1..3), as a Set of field rows. The league pays
// everyone tied for the lead. Preferred source: ESPN's per-round
// currentPosition (a number shared by ties). Older seasons lack it, so fall
// back to cumulative strokes; ESPN records unplayed/suspended rounds as 0, so
// a round only counts when it is a plausible score.
const played = x => x.v != null && x.v >= 50;
export function leadersAfter(ev, r) {
  if (!ev._lead) ev._lead = {};
  if (ev._lead[r]) return ev._lead[r];
  const byPos = ev.field.filter(f => f.rounds?.find(x => x.r === r)?.pos === 1 && played(f.rounds.find(x => x.r === r)));
  if (byPos.length) return (ev._lead[r] = new Set(byPos));
  let best = Infinity; const tot = new Map();
  for (const f of ev.field) {
    const rs = (f.rounds || []).filter(x => x.r <= r);
    if (rs.length < r || !rs.every(played)) continue;
    const t = rs.reduce((n, x) => n + x.v, 0);
    tot.set(f, t); if (t < best) best = t;
  }
  return (ev._lead[r] = new Set([...tot].filter(([, t]) => t === best).map(([f]) => f)));
}
