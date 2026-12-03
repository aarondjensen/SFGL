// api/_auth.js — server-only auth helpers shared by the serverless functions.
// ============================================================================
// Kept out of _constants.js on purpose: that file is also bundled into the
// browser (src/ may import from api/), and node:crypto does not exist there.
// Nothing under src/ may import this file.
// ============================================================================

import { timingSafeEqual } from 'node:crypto';

// Constant-time string comparison for secrets (CRON_SECRET). `===` returns at
// the first differing byte, which leaks how much of a guess was right. Lengths
// are compared first because timingSafeEqual throws on unequal lengths; the
// length of the secret is not itself sensitive.
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

// Pull the bearer token out of an Authorization header ('' when absent).
export function bearerToken(req) {
  const h = req.headers.authorization || '';
  return /^Bearer\s+/i.test(h) ? h.replace(/^Bearer\s+/i, '').trim() : '';
}
