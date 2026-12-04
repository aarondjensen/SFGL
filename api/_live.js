// Maps the shared golf-data service's /api/v1/live response onto the shape RostersView already
// consumes from /api/live: { state, tournamentName, players: [{ name, score, totalScore, position, thru, isCut, isWD }] }.
// Shared `_` file: imported by api/live.js and the test, not a route.

const etTime = (iso) => new Date(iso).toLocaleTimeString('en-US', {
  hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York',
});

export function mapServiceLive(svc) {
  const players = (svc?.players || []).map((p) => ({
    name: p.name,
    totalScore: p.totalScore ?? 0,
    score: p.score ?? 'E',
    position: p.position || '',
    // Same contract as before: 'F', a hole number, a tee-time string, or ''.
    thru: p.thru || (p.teeTime ? etTime(p.teeTime) : ''),
    isCut: !!p.isCut,
    isWD: !!p.isWD,
  })).filter((p) => p.name);
  return { state: svc?.event?.state || 'pre', players, tournamentName: svc?.event?.name || '' };
}

// null when the service is unreachable or has nothing usable, so the caller falls back to its scrape.
export async function fetchServiceLive(baseUrl, fetchImpl = fetch) {
  try {
    const r = await fetchImpl(`${baseUrl}/api/v1/live`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const out = mapServiceLive(await r.json());
    return out.players.length && out.tournamentName ? out : null;
  } catch { return null; }
}
