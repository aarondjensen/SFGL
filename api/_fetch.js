// api/_fetch.js — fetch() with a hard timeout.
//
// Plain fetch() waits as long as the other side lets it. On Vercel that means a hung upstream
// (pgatour.com, ESPN, an odds book, Brevo, our own /api/* when a cron action calls it) holds the
// serverless function until the platform kills it, and cron runs stack up behind it. Every outbound
// call in api/ goes through fetchT so a slow upstream fails fast and the caller's existing
// try/catch (or fallback source) takes over. test-fetch-timeouts.mjs keeps new raw fetch() calls out.
//
//   const resp = await fetchT(url, { headers }, 8000);   // third argument: milliseconds
//
// A caller-supplied `signal` still works; whichever fires first wins.
export const DEFAULT_TIMEOUT_MS = 10000;

export function fetchT(url, opts = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const { signal, ...rest } = opts || {};
  const timeout = AbortSignal.timeout(timeoutMs);
  return fetch(url, { ...rest, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
}
