// api/_cronAuth.js — who may call which /api/cron action, split out of cron.js.
// ============================================================================
// Server-only (imports firebase-admin and node:crypto): nothing under src/ may
// import this file. `getApp` is passed in rather than imported so there is one
// Firebase Admin initialisation, owned by cron.js.
// ============================================================================

import { getAuth } from 'firebase-admin/auth';
import { safeEqual } from './_auth.js';

// ── Auth ────────────────────────────────────────────────────────────────────
// Two classes of caller, two credentials:
//
//   SCHEDULER actions  — pinged by cron-job.org. Require Bearer CRON_SECRET.
//   COMMISSIONER actions — invoked from the commish panel in the browser.
//     Require a Firebase ID token whose `commissioner` custom claim is true
//     (the same claim the app's own commish gate reads). Bearer CRON_SECRET is
//     also accepted so curl-based ops/runbooks keep working.
//
// These four used to be in a NO_AUTH_ACTIONS set and ran with NO authentication
// whatsoever. That let anyone on the internet POST to notify-results and email
// every manager from the league's domain with attacker-supplied content,
// rewrite the cron-job.org schedules via sync-cron-schedule, force Firestore
// writes via resync-legacy-tournaments, and burn scrape budget via pgat-stats.
export const COMMISSIONER_ACTIONS = new Set([
  'notify-results', 'pgat-stats', 'sync-cron-schedule', 'resync-legacy-tournaments',
  'name-audit',
]);

// Verify the caller is the commissioner. Returns null when authorized, or an
// { status, error } object to return to the client. Fails CLOSED on every
// error path (bad token, expired token, missing claim, verification throw).
export async function requireCommissioner(req, getApp) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    return { status: 401, error: 'Missing bearer token' };
  }
  const token = header.slice('Bearer '.length).trim();

  // Ops escape hatch: the shared cron secret is equally privileged.
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret && safeEqual(token, cronSecret)) return null;

  try {
    const decoded = await getAuth(getApp()).verifyIdToken(token);
    if (decoded?.commissioner === true) return null;
    return { status: 403, error: 'Commissioner access required' };
  } catch (err) {
    console.warn('[cron] ID token verification failed:', err?.message || err);
    return { status: 401, error: 'Invalid or expired token' };
  }
}
