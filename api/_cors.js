// api/_cors.js — one CORS policy for the public GET endpoints.
// ============================================================================
// These endpoints used to answer `Access-Control-Allow-Origin: *`, which lets
// any website call them from a visitor's browser and spend this project's
// function time and upstream (pgatour.com / ESPN) goodwill. The app itself only
// ever calls them same-origin — the web build, the dev proxy, and the Capacitor
// shells (which live-load https://www.sfglgolf.com) — and same-origin requests
// need no CORS headers at all. So the policy is: reflect an origin only when it
// is ours, and send nothing otherwise.
//
// `Vary: Origin` is mandatory because several of these responses are cached on
// the CDN (s-maxage); without it a cached copy carrying one origin's header
// would be served to another.
// ============================================================================

const ALLOWED_ORIGINS = new Set([
  'https://www.sfglgolf.com',
  'https://sfglgolf.com',
]);

export function originIsOurs(origin) {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  return /^https?:\/\/localhost(:\d+)?$/.test(origin); // local dev
}

export function applyCors(req, res, methods = 'GET, OPTIONS') {
  const origin = req.headers?.origin;
  res.setHeader('Vary', 'Origin');
  if (originIsOurs(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', methods);
}
