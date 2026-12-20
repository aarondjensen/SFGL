// api/_golfData.js — thin clients for the shared golf-data service (same one Green Jacket Pool and
// Fantasy Hackers use). Every function returns null when the service is unreachable or has nothing
// usable, so the caller falls back to its own scrape exactly as it ran before the service existed.
// Shared `_` file: imported by api routes and tests, not a route itself.
import { fetchT } from './_fetch.js';
import { GOLF_DATA_URL } from './_constants.js';
import { reconcileRoundLeaders } from './_roundLeaders.js';

async function getJson(path, qs, timeoutMs, fetchImpl) {
  try {
    const url = `${GOLF_DATA_URL}${path}${qs ? `?${qs}` : ''}`;
    const r = fetchImpl ? await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) }) : await fetchT(url, {}, timeoutMs);
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

// World rankings: { players: [{ name, worldRank }], count, pagesFetched, totalPages } — the shape /api/owgr always returned.
export async function fetchServiceOwgr(fetchImpl) {
  const j = await getJson('/api/v1/owgr', '', 20000, fetchImpl);
  if (!Array.isArray(j?.players) || !j.players.length) return null;
  const { players, count, pagesFetched, totalPages } = j;
  return { players, count: count ?? players.length, pagesFetched: pagesFetched ?? null, totalPages: totalPages ?? null };
}

// Official earnings, mapped onto /api/pga-results' shape: { players, roundLeaders, status, resolvedUrl }.
// The service returns the tour's own leaders and the score-derived ones separately; they are reconciled
// here with the same per-round rule SFGL always used (see reconcileRoundLeaders).
export async function fetchServiceResults({ url, pgaTourId, name, year }, fetchImpl) {
  const qs = new URLSearchParams();
  if (url) qs.set('url', url);
  if (pgaTourId) qs.set('pgaTourId', pgaTourId);
  if (name) qs.set('name', name);
  if (year) qs.set('year', year);
  const j = await getJson('/api/v1/official-results', qs.toString(), 20000, fetchImpl);
  if (!Array.isArray(j?.players) || !j.players.length || !j.status) return null;
  return {
    players: j.players,
    roundLeaders: reconcileRoundLeaders(j.roundLeaders?.json, j.roundLeaders?.table),
    status: j.status,
    resolvedUrl: j.resolvedUrl,
  };
}
