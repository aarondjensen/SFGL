// api/push.js
// ─────────────────────────────────────────────────────────────────────────────
// Server-side FCM push sender for SFGL.
//
// POST /api/push  (requires Authorization: Bearer <CRON_SECRET | Firebase ID token>)
//
// Body:
//   {
//     event:      'waiver_won' | 'waiver_lost' | 'lineup_lock' | 'test' | ...
//     title:      string  — notification heading
//     body:       string  — notification body text
//     deepLink:   '#standings' | '#rosters' | '#transactions' | ...
//     recipients: 'all' | string[] — teamIds (or 'all' = every team's tokens)
//   }
//
// Returns:
//   {
//     sent:         number  — successful deliveries
//     failed:       number  — failed deliveries (token rejected, etc)
//     totalTokens:  number  — how many tokens were attempted
//     cleanedUp:    number  — invalid tokens that were removed from Firestore
//   }
//
// Authentication: CRON_SECRET for server-to-server, or a verified Firebase ID
// token (commissioner claim, or ownership of the team in asTeamId). Callers
// that prove neither get 401/403.
//
// Wave J Round 6: web push notifications, batch 1 (scaffolding). This
// endpoint is callable today but no event triggers are wired up yet — only
// the test push from AdminView.
// ─────────────────────────────────────────────────────────────────────────────

import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { getAuth } from 'firebase-admin/auth';
import { isEventEnabled, dedupeTokenDocs } from './_constants.js';
import { safeEqual, bearerToken } from './_auth.js';

const ALLOWED_ORIGINS = new Set(['https://www.sfglgolf.com', 'https://sfglgolf.com']);
const MAX_TITLE = 120;
const MAX_BODY = 400;

// ── Firebase Admin init (mirrors api/cron.js pattern) ───────────────────────
function getApp() {
  if (getApps().length) return getApps()[0];
  const sa = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!sa) throw new Error('FIREBASE_SERVICE_ACCOUNT env var not set');
  return initializeApp({ credential: cert(JSON.parse(sa)) });
}

const db = getFirestore(getApp());
const messaging = getMessaging(getApp());

export default async function handler(req, res) {
  // CORS preflight
  // Credentialed bearer-token endpoint: reflect only our own origins, not '*'.
  const origin = req.headers.origin;
  res.setHeader('Access-Control-Allow-Origin', ALLOWED_ORIGINS.has(origin) ? origin : 'https://www.sfglgolf.com');
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'method not allowed' });
  }

  // ── Parse + validate ──────────────────────────────────────────────────────
  const { event, title, body, deepLink, recipients, asCommishOfTeamId, asTeamId } = req.body || {};
  if (!event || !title || !body) {
    return res.status(400).json({ error: 'missing required fields: event, title, body' });
  }
  if (typeof title !== 'string' || typeof body !== 'string' || title.length > MAX_TITLE || body.length > MAX_BODY) {
    return res.status(400).json({ error: `title (<=${MAX_TITLE}) and body (<=${MAX_BODY}) must be short strings` });
  }
  if (!recipients) {
    return res.status(400).json({ error: 'missing recipients (use "all" or an array of teamIds)' });
  }
  // Only in-app hash routes. The value is echoed into a notification link, so
  // never accept an arbitrary string from the caller.
  if (deepLink !== undefined && !/^#?[a-z0-9-]{1,40}$/i.test(String(deepLink))) {
    return res.status(400).json({ error: 'invalid deepLink' });
  }

  // ── Auth ──────────────────────────────────────────────────────────────────
  // Three paths, all of which prove WHO is calling:
  //   1. CRON_SECRET (server-to-server). Can send any event to anyone.
  //   2. A Firebase ID token carrying the `commissioner` custom claim. May send
  //      COMMISH_ALLOWED_EVENTS.
  //   3. A Firebase ID token for a signed-in, non-guest user who owns the team
  //      named in `asTeamId` (team_claims/{asTeamId}.uid === token uid). May
  //      send MANAGER_ALLOWED_EVENTS.
  //
  // This used to accept a bare team id as proof of identity — "verify the team
  // exists" — and team ids are short guessable strings, so anyone on the
  // internet could send any whitelisted push to every device. The team ids in
  // the body are now only a claim about which team the (verified) caller acts
  // as, never the credential itself.
  const COMMISH_ALLOWED_EVENTS = new Set([
    'test',             // diagnostic pushes from AdminView
    'commishModified',  // commish-modified-roster pushes from TransactionsView
    'results',          // tournament results pushes from TournamentResultsPanel
  ]);
  const MANAGER_ALLOWED_EVENTS = new Set([
    'freeAgent',        // FA add/drop broadcasts from AddDropPlayerModal
  ]);
  const token = bearerToken(req);
  const expectedSecret = process.env.CRON_SECRET;
  const isCronAuth = !!expectedSecret && safeEqual(token, expectedSecret);

  if (!isCronAuth) {
    const isCommishEvent = COMMISH_ALLOWED_EVENTS.has(event);
    const isManagerEvent = MANAGER_ALLOWED_EVENTS.has(event);
    if (!isCommishEvent && !isManagerEvent) {
      return res.status(401).json({ error: `unauthorized: event '${event}' requires CRON_SECRET` });
    }
    if (!token) {
      return res.status(401).json({ error: 'unauthorized: sign-in token required' });
    }
    let decoded;
    try {
      decoded = await getAuth(getApp()).verifyIdToken(token);
    } catch (err) {
      console.warn('[push] ID token verification failed:', err?.message || err);
      return res.status(401).json({ error: 'unauthorized: invalid or expired token' });
    }
    if (decoded?.firebase?.sign_in_provider === 'anonymous') {
      return res.status(403).json({ error: 'forbidden: guests cannot send pushes' });
    }

    if (isCommishEvent) {
      if (decoded.commissioner !== true) {
        return res.status(403).json({ error: 'forbidden: commissioner only' });
      }
    } else {
      if (!asTeamId || typeof asTeamId !== 'string') {
        return res.status(401).json({ error: `unauthorized: '${event}' events require asTeamId` });
      }
      try {
        const claim = await db.collection('team_claims').doc(asTeamId).get();
        if (!claim.exists || claim.data()?.uid !== decoded.uid) {
          return res.status(403).json({ error: 'forbidden: you do not own that team' });
        }
      } catch (err) {
        console.error('[push] manager auth lookup failed:', err);
        return res.status(500).json({ error: 'auth lookup failed' });
      }
    }
  }
  void asCommishOfTeamId; // accepted for older clients; no longer a credential

  // ── Resolve recipients → list of FCM tokens ──────────────────────────────
  let tokenDocs = [];
  try {
    if (recipients === 'all') {
      // Fetch every token in the system
      const snap = await db.collection('pushTokens').get();
      tokenDocs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    } else if (Array.isArray(recipients)) {
      // Firestore 'in' query supports up to 30 elements; chunk if needed.
      // For a 5-team league we'll never hit this, but guard anyway.
      const chunks = [];
      for (let i = 0; i < recipients.length; i += 30) {
        chunks.push(recipients.slice(i, i + 30));
      }
      for (const chunk of chunks) {
        const snap = await db.collection('pushTokens').where('teamId', 'in', chunk).get();
        tokenDocs.push(...snap.docs.map(d => ({ id: d.id, ...d.data() })));
      }
    } else {
      return res.status(400).json({ error: 'recipients must be "all" or an array of teamIds' });
    }
  } catch (err) {
    console.error('[push] failed to fetch tokens:', err);
    return res.status(500).json({ error: 'failed to fetch recipient tokens', details: err.message });
  }

  // Collapse to one delivery per physical device before sending, so a device
  // with a lingering rotated-token doc isn't notified twice. Shared logic in
  // _constants.js (same collapse cron.js uses).
  tokenDocs = dedupeTokenDocs(tokenDocs);

  // ── Apply per-event preferences (Wave J Round 6 batch 3-4) ─────────────
  // Each team can disable specific event types via team.notificationPrefs.
  // We filter the token list here before sending.
  //
  // Special cases:
  //   • event='test' → bypass prefs entirely (diagnostic must always deliver)
  //   • everything else → isEventEnabled decides, which understands the
  //     { push, email } object shape, the legacy bare boolean, and unset
  //     (→ DEFAULTS_ON). It is the same resolver cron.js uses, so a manager's
  //     opt-out means the same thing no matter which sender fires.
  //
  // We batch-load all relevant team docs once instead of one Firestore read
  // per token, since multiple tokens from the same team would otherwise
  // duplicate the lookup.
  //
  // isEventEnabled is imported from ./_constants.js (shared with api/cron.js).
  // The client mirror is src/api/pushNotifications.js NOTIFICATION_EVENTS;
  // keep that one in sync when adding a new default-on event.
  let skipped = 0;
  if (event !== 'test' && tokenDocs.length > 0) {
    const teamIds = [...new Set(tokenDocs.map(t => t.teamId).filter(Boolean))];
    const teamPrefs = {};  // teamId → prefs map
    try {
      // Batch-load — chunked by 30 (Firestore 'in' limit)
      for (let i = 0; i < teamIds.length; i += 30) {
        const chunk = teamIds.slice(i, i + 30);
        const teamSnap = await db.collection('teams').where('__name__', 'in', chunk).get();
        teamSnap.forEach(d => { teamPrefs[d.id] = d.data()?.notificationPrefs || {}; });
      }
    } catch (err) {
      console.warn('[push] prefs batch load failed:', err.message);
      // On lookup failure, fail safe by dropping all sends
      return res.status(500).json({ error: 'prefs lookup failed', details: err.message });
    }
    const before = tokenDocs.length;
    tokenDocs = tokenDocs.filter(t => isEventEnabled(teamPrefs[t.teamId], event, 'push'));
    skipped = before - tokenDocs.length;
  }

  if (tokenDocs.length === 0) {
    return res.status(200).json({ sent: 0, failed: 0, totalTokens: 0, cleanedUp: 0, skipped, message: skipped > 0 ? 'all recipients opted out' : 'no tokens to send to' });
  }

  // ── Build the FCM message payload ────────────────────────────────────────
  const buildMessage = (token) => ({
    token,
    notification: {
      title,
      body,
    },
    // `data` carries extra structured payload available to the service worker.
    // FCM requires all data values to be strings — we coerce here.
    data: {
      eventType: String(event),
      deepLink:  String(deepLink || '#standings'),
    },
    // Web-specific options: icon path, click action handled by SW.
    webpush: {
      notification: {
        icon: '/web-app-manifest-192x192.png',
        badge: '/web-app-manifest-192x192.png',
      },
      fcmOptions: {
        // The link FCM will open when the notification is clicked. This is a
        // fallback for browsers that don't have a service worker handler.
        link: deepLink ? `https://sfglgolf.com/${deepLink.startsWith('#') ? deepLink : '#' + deepLink}` : 'https://sfglgolf.com/',
      },
    },
  });

  // ── Send in parallel, collect results ────────────────────────────────────
  let sent = 0;
  let failed = 0;
  const invalidTokens = [];  // tokens to clean up from Firestore

  await Promise.all(tokenDocs.map(async (doc) => {
    try {
      await messaging.send(buildMessage(doc.token || doc.id));
      sent++;
    } catch (err) {
      failed++;
      // FCM error codes that mean "this token is permanently dead":
      //   messaging/registration-token-not-registered
      //   messaging/invalid-registration-token
      //   messaging/invalid-argument (sometimes — token format wrong)
      const code = err.errorInfo?.code || err.code || '';
      const isDead = code.includes('registration-token-not-registered') ||
                     code.includes('invalid-registration-token');
      if (isDead) {
        invalidTokens.push(doc.id);
      } else {
        console.warn(`[push] send failed (${code}):`, err.message);
      }
    }
  }));

  // ── Clean up invalid tokens ──────────────────────────────────────────────
  // Delete Firestore docs for tokens FCM said are dead. Prevents repeated
  // failures on every push, and keeps the token collection clean.
  let cleanedUp = 0;
  if (invalidTokens.length > 0) {
    const batch = db.batch();
    invalidTokens.forEach(id => batch.delete(db.collection('pushTokens').doc(id)));
    try {
      await batch.commit();
      cleanedUp = invalidTokens.length;
    } catch (err) {
      console.warn('[push] failed to clean up invalid tokens:', err);
    }
  }

  return res.status(200).json({
    sent,
    failed,
    totalTokens: tokenDocs.length,
    cleanedUp,
    skipped,
  });
}
