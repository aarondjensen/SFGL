// src/api/pushSend.js
// ─────────────────────────────────────────────────────────────────────────────
// Outbound push TRIGGERS. Three thin POSTs to /api/push and nothing else — no
// Firebase SDK, no browser permission state, no token storage.
//
// Split out of pushNotifications.js, which imports firebase/messaging at module
// scope. Two modals on the app's critical path (Add/Drop and Add Transaction)
// import nothing from that file except these senders, and the import alone was
// pulling @firebase/messaging and @firebase/installations into the main bundle
// on every first load — for three fetch() calls. The server does the actual
// sending; the client only asks.
//
// pushNotifications.js re-exports all three, so code that already has the FCM
// module loaded (the notification settings modal, the admin panels) can keep
// treating it as the single import surface for anything push-related.
// ─────────────────────────────────────────────────────────────────────────────

import { auth } from './_init.js';

// The server authenticates by verifying the caller's Firebase ID token. Team
// ids in the body are only claims about which team the caller acts as.
const authHeaders = async () => {
  const headers = { 'Content-Type': 'application/json' };
  try {
    const token = await auth.currentUser?.getIdToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  } catch (e) {
    console.warn('[pushSend] could not read ID token:', e?.message || e);
  }
  return headers;
};

/**
 * Trigger a commish-authorized push (test or commishModified events).
 *
 * Used by AdminView (test pushes) and TransactionsView (when commish modifies
 * a manager's roster). Authenticated by the commissioner's ID token — no
 * CRON_SECRET client-side.
 *
 * @param {Object} opts
 * @param {string} opts.event            — 'test' or 'commishModified'
 * @param {string} opts.commishTeamId    — current commish's teamId (auth check)
 * @param {string|string[]} opts.recipients — 'all' or array of teamIds
 * @param {string} opts.title            — notification heading
 * @param {string} opts.body             — notification body
 * @param {string} [opts.deepLink]       — optional URL hash
 */
export const sendCommishPush = async ({ event, commishTeamId, recipients, title, body, deepLink = '#standings' }) => {
  const resp = await fetch('/api/push', {
    method: 'POST',
    headers: await authHeaders(),
    body: JSON.stringify({
      event,
      title,
      body,
      deepLink,
      recipients,
      asCommishOfTeamId: commishTeamId,
    }),
  });
  const data = await resp.json();
  if (!resp.ok) {
    throw new Error(data.error || `HTTP ${resp.status}`);
  }
  return data;
};

/**
 * Trigger a manager-authorized push. Used for events any manager can
 * dispatch — currently 'freeAgent' (FA add/drop broadcast) and 'results'
 * (tournament results broadcast).
 *
 * Auth: the server verifies the caller's ID token and that they own `teamId`
 * (team_claims). The event whitelist on the server (MANAGER_ALLOWED_EVENTS)
 * still bounds which events this path can trigger.
 *
 * @param {Object} opts
 * @param {string} opts.event       — 'freeAgent' or 'results'
 * @param {string} opts.teamId      — the manager's own teamId (auth check)
 * @param {string|string[]} opts.recipients — 'all' or array of teamIds
 * @param {string} opts.title
 * @param {string} opts.body
 * @param {string} [opts.deepLink]
 */
export const sendManagerPush = async ({ event, teamId, recipients, title, body, deepLink = '#standings' }) => {
  const resp = await fetch('/api/push', {
    method: 'POST',
    headers: await authHeaders(),
    body: JSON.stringify({
      event,
      title,
      body,
      deepLink,
      recipients,
      asTeamId: teamId,
    }),
  });
  const data = await resp.json();
  if (!resp.ok) {
    throw new Error(data.error || `HTTP ${resp.status}`);
  }
  return data;
};

/**
 * Trigger a test push from the commissioner's AdminView.
 *
 * Calls /api/push with event='test', which uses a lighter auth check
 * (verifies the commish's team has isCommissioner=true) instead of
 * requiring the CRON_SECRET. This lets the test button work without
 * exposing the secret to the browser.
 *
 * @param {Object} opts
 * @param {string} opts.commishTeamId    — current commish's teamId (auth check)
 * @param {string|string[]} opts.recipients — 'all' or array of teamIds
 * @param {string} opts.title            — notification heading
 * @param {string} opts.body             — notification body
 * @param {string} [opts.deepLink]       — optional URL hash to navigate to
 *
 * Returns the API response: { sent, failed, totalTokens, cleanedUp }.
 */
export const sendTestPush = async ({ commishTeamId, recipients, title, body, deepLink = '#standings' }) => {
  return sendCommishPush({ event: 'test', commishTeamId, recipients, title, body, deepLink });
};

