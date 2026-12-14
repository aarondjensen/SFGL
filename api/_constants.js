// api/_constants.js — shared constants for serverless functions.
// ============================================================================
// Single source of truth for values that were previously duplicated across
// multiple /api functions. The leading underscore tells Vercel NOT to treat
// this file as a routable serverless function; it is only ever imported by
// sibling functions (cron.js, push.js), so it doesn't count against the
// Hobby-plan function cap.
//
// Previously DEFAULTS_ON was hand-copied into both api/cron.js and api/push.js
// with a "keep these in sync" comment. Importing it from here removes that
// hazard — change the set once and both senders pick it up.
// ============================================================================

// ── pgatour.com scraping helpers ─────────────────────────────────────────────
// Shared by api/field.js, live.js, pga-results.js, pga-schedule.js, and
// cron.js — each previously carried its own copy (cron's was named
// pgatExtractNextData), with the usual keep-in-sync hazard.

// Pull the parsed __NEXT_DATA__ JSON blob out of a pgatour.com HTML page.
export function extractNextData(html) {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

// Tournament name → pgatour.com URL slug. '&' (and other symbols) must be
// DROPPED, not hyphenated: "AT&T Pebble Beach Pro-Am" →
// "att-pebble-beach-pro-am". The old field.js variant hyphenated symbol runs,
// producing "at-t-pebble-beach-pro-am", which 404s on pgatour.com.
export function nameToSlug(name) {
  return name.toLowerCase().replace(/['']/g, '').replace(/[^a-z0-9\s-]/g, '').trim().replace(/\s+/g, '-');
}

// Filter for PGA Tour events only. PGA Tour's tourCode is 'R' across their
// data; other tours have 'H' = Korn Ferry, 'S' = Champions, 'P' = LPGA,
// 'X' = LIV, etc. Some objects use other field names — tour.id, tourId,
// tour.code — so we check several. Returns true if the tournament looks like
// PGA Tour OR if we can't tell (fail open rather than skip everything —
// we're scraping pgatour.com, so unknown is probably PGA Tour).
export const isPgaTourTournament = (t) => {
  if (!t || typeof t !== 'object') return true;
  const code = t.tourCode || t.tour?.code || t.tour?.id || t.tourId || '';
  const name = String(t.tour?.name || t.tourName || '').toLowerCase();
  // Explicit non-PGA Tour signals
  if (code === 'H' || code === 'S' || code === 'P' || code === 'X' || code === 'M') return false;
  if (name.includes('korn') || name.includes('champion') || name.includes('lpga') || name.includes('liv') || name.includes('dp world')) return false;
  // Explicit PGA Tour signal — preferred
  if (code === 'R') return true;
  if (name.includes('pga tour')) return true;
  return true;
};

// Notification events that are ON by default when a team has no explicit
// per-event preference stored.
//   • team has no prefs map at all        → fall through to these defaults
//   • event present in this set           → fire unless prefs[event] === false
//   • event NOT in this set               → require explicit opt-in (default OFF)
//
// NOTE: the client mirror lives in src/api/pushNotifications.js as the
// per-event `default: true` flags on each NOTIFICATION_EVENTS entry. That file
// is a different deploy target (Vite-bundled, runs in the browser) and uses a
// richer object shape for the settings UI, so it intentionally isn't imported
// here. When adding a new default-on event, update both this set and the
// matching pushNotifications.js entry.
export const DEFAULTS_ON = new Set([
  'waivers', 'lineupLock', 'freeAgent', 'results', 'commishModified', 'leadChange', 'fieldCheck',
  'offseason',
]);

// Resolve one team's preference for one event on one channel. This is the
// SINGLE place either sender decides "does this go out?" — cron.js
// (sendPushToTeam) and push.js (token filter) both call it.
//
// A stored pref value comes in one of three shapes, and every sender must
// understand all three:
//   • { push, email } object → per-channel (the shape the client now WRITES via
//     buildChannelPrefUpdate). A missing channel key inside the object falls
//     back to the event default, matching getEventChannelPrefs client-side.
//   • bare boolean           → legacy single switch; both channels inherit it.
//   • missing / unset        → DEFAULTS_ON decides.
//
// Why this exists: both senders previously tested `typeof prefs[event] ===
// 'boolean'` and fell through to DEFAULTS_ON for anything else — so an
// object-shaped pref with push:false was read as "no explicit preference" and
// the push WENT OUT ANYWAY, silently overriding an opt-out. Keep this mirroring
// getEventChannelPrefs in src/api/pushNotifications.js (separate deploy target,
// can't be imported here).
//
// Note the email channel is accepted but no server path sends event email yet;
// it's here so the two stay symmetric when one does.
export function isEventEnabled(prefs, event, channel = 'push') {
  const stored = prefs?.[event];
  if (stored && typeof stored === 'object') {
    const value = stored[channel];
    return typeof value === 'boolean' ? value : DEFAULTS_ON.has(event);
  }
  if (typeof stored === 'boolean') return stored;
  return DEFAULTS_ON.has(event);
}

// ── Push-token de-duplication ───────────────────────────────────────────────
// A single physical device can end up with MORE THAN ONE deliverable pushTokens
// doc, which makes that device receive the same push twice. Two causes:
//   (1) the exact same FCM token written to two docs (defensive), and
//   (2) FCM token ROTATION — the device re-registers under a fresh token and
//       the previous doc lingers, still briefly deliverable.
// Both senders (cron.js handleLeadWatch → sendPushToTeam, and push.js) must
// collapse to ONE delivery per device before calling messaging.send(), or the
// phone double-fires (e.g. the round-leader "is in the lead!" push arriving
// twice). This is the single source of truth for that collapse.

// Normalize a Firestore/JS timestamp to epoch millis. Handles Firestore
// Timestamp objects (admin + web shapes), Date, number, and ISO strings.
export function tsMillis(v) {
  if (!v) return 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'string') { const t = Date.parse(v); return Number.isFinite(t) ? t : 0; }
  if (typeof v.toMillis === 'function') { try { return v.toMillis(); } catch { return 0; } }
  if (typeof v._seconds === 'number') return v._seconds * 1000 + Math.floor((v._nanoseconds || 0) / 1e6);
  if (typeof v.seconds === 'number') return v.seconds * 1000 + Math.floor((v.nanoseconds || 0) / 1e6);
  if (v instanceof Date) return v.getTime();
  return 0;
}

// Collapse a list of pushTokens docs to one-per-device. Within each device
// group the NEWEST doc (by updatedAt, then createdAt) wins; older siblings are
// dropped from THIS send only — they are NOT deleted here (registration-side
// cleanup + dead-token pruning handle removal). Device grouping precedence:
//   • stable `deviceId` when present (new docs; exact device key), else
//   • `userAgent` scoped by teamId (legacy docs predating deviceId — this is
//     what catches the rotation case where the token differs but the device is
//     the same), else
//   • the token string itself (never collapse unknown-UA docs together).
// A first pass also collapses byte-identical token strings, since sending to
// the same FCM token twice always double-fires regardless of doc shape.
export function dedupeTokenDocs(tokenDocs) {
  if (!Array.isArray(tokenDocs) || tokenDocs.length < 2) return tokenDocs || [];

  const newer = (a, b) =>
    tsMillis(a.updatedAt || a.createdAt) >= tsMillis(b.updatedAt || b.createdAt);

  // Pass 1 — identical FCM token string ⇒ same device.
  const byToken = new Map();
  for (const d of tokenDocs) {
    const tok = d.token || d.id;
    if (!tok) continue;
    const prev = byToken.get(tok);
    if (!prev || newer(d, prev)) byToken.set(tok, d);
  }

  // Pass 2 — same device under a rotated token.
  const byDevice = new Map();
  for (const d of byToken.values()) {
    const key = d.deviceId
      ? `dev:${d.deviceId}`
      : (d.userAgent ? `ua:${d.teamId || ''}:${d.userAgent}` : `tok:${d.token || d.id}`);
    const prev = byDevice.get(key);
    if (!prev || newer(d, prev)) byDevice.set(key, d);
  }

  return [...byDevice.values()];
}

// Shared golf data service (also used by Green Jacket Pool and Fantasy Hackers). Serves ESPN's
// leaderboard JSON unmodified, so callers can parse it exactly as they would ESPN's own.
export const GOLF_DATA_URL = process.env.GOLF_DATA_URL || 'https://golf-data-chi.vercel.app';
