// api/_admin.js — the one place the Firebase Admin app is initialised.
// ============================================================================
// Shared by api/cron.js and api/push.js (they used to carry identical copies).
// The leading underscore keeps Vercel from routing it, so it does not count
// against the Hobby-plan function cap. FIREBASE_SERVICE_ACCOUNT is the full
// JSON key; never log or return it.
// ============================================================================
import { initializeApp, getApps, cert } from 'firebase-admin/app';

export function getApp() {
  if (getApps().length) return getApps()[0];
  const sa = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!sa) throw new Error('FIREBASE_SERVICE_ACCOUNT env var not set');
  return initializeApp({ credential: cert(JSON.parse(sa)) });
}
