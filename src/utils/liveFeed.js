// src/utils/liveFeed.js
// ============================================================================
// The one client for /api/live. RostersView and TournamentsView used to each
// carry their own fetch and their own copy of the tournament-name matcher, so a
// manager with both tabs mounted polled the same endpoint twice every five
// minutes, and the two matchers were free to drift apart.
//
// fetchLiveShared() collapses concurrent callers onto one request and serves a
// result younger than FRESH_MS from memory, so however many views ask, the
// network sees at most one request per window.
// ============================================================================

const FRESH_MS = 60 * 1000;

let _inflight = null;
let _last = { at: 0, data: null };

export function fetchLiveShared() {
  if (Date.now() - _last.at < FRESH_MS) return Promise.resolve(_last.data);
  if (_inflight) return _inflight;
  _inflight = fetch('/api/live')
    .then(r => (r.ok ? r.json() : null))
    .then(data => { _last = { at: Date.now(), data }; return data; })
    .finally(() => { _inflight = null; });
  return _inflight;
}

// Test hook — module state otherwise leaks between cases.
export function _resetLiveFeed() { _inflight = null; _last = { at: 0, data: null }; }

const GENERIC = new Set(['the', 'presented', 'open', 'championship', 'classic', 'invitational', 'challenge', 'tournament', 'cup', 'golf', 'am', 'proam']);

// Does the leaderboard's event name refer to the tournament the app thinks is
// playing? Handles "RBC Heritage" vs "RBC Heritage presented by Boeing". A
// single shared GENERIC word ("open", "championship") is not enough — otherwise
// "U.S. Open" would match "RBC Canadian Open" — so it needs a shared
// DISTINCTIVE word, or two shared words.
export function tournamentNamesMatch(liveName, appName) {
  if (!liveName || !appName) return false;
  const norm = s => s.toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();
  const a = norm(liveName);
  const b = norm(appName);
  if (a === b) return true;
  if (a.includes(b) || b.includes(a)) return true;
  const sig = s => s.split(/\s+/).filter(w => w.length > 2);
  const aw = sig(a);
  const bw = sig(b);
  const shared = bw.filter(w => aw.includes(w));
  const distinctiveShared = shared.filter(w => !GENERIC.has(w));
  return distinctiveShared.length >= 1 || shared.length >= 2;
}
