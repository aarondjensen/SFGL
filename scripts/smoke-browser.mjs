// scripts/smoke-browser.mjs — boot the production bundle in a real browser.
// ============================================================================
// What the Node guard scripts cannot catch: a bundle that builds fine and then
// throws on first render, a missing chunk, a CSP/asset mistake. This serves
// dist/ with `vite preview`, opens it in headless Chromium and asserts that
//   • no uncaught page error is thrown while booting, and
//   • something is rendered into #root (the auth screen or the loading splash).
//
// It talks to no real Firebase: the build is given dummy VITE_FIREBASE_* values
// and the browser's Firebase requests are aborted. So it proves the app BOOTS,
// not that sign-in or data work.
//
// Not part of `npm test`: it needs a browser. `npm run smoke` runs it, and it
// skips cleanly (exit 0) when Playwright is not installed.
//
//   npm run smoke
// ============================================================================
/* global document */ // page.evaluate runs in the browser
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

// require(), not import: a globally installed Playwright (NODE_PATH) resolves
// through CommonJS but not through ESM, and Playwright is deliberately not a
// dependency of this repo.
let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); }
catch { console.log('smoke: playwright not installed — skipped'); process.exit(0); }

const env = {
  ...process.env,
  VITE_FIREBASE_API_KEY: 'dummy', VITE_FIREBASE_AUTH_DOMAIN: 'dummy.firebaseapp.com',
  VITE_FIREBASE_PROJECT_ID: 'dummy', VITE_FIREBASE_STORAGE_BUCKET: 'dummy.appspot.com',
  VITE_FIREBASE_MESSAGING_SENDER_ID: '1', VITE_FIREBASE_APP_ID: '1:1:web:1',
};
const build = spawnSync('npx', ['vite', 'build', '--outDir', 'dist-smoke'], { env, encoding: 'utf8' });
if (build.status !== 0) { console.error(build.stdout + build.stderr); process.exit(1); }

const PORT = 4179;
const server = spawn('npx', ['vite', 'preview', '--outDir', 'dist-smoke', '--port', String(PORT), '--strictPort'], { env, stdio: 'ignore' });
const cleanup = () => { server.kill('SIGTERM'); spawnSync('rm', ['-rf', 'dist-smoke']); };
process.on('exit', cleanup);

const up = async () => {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`http://localhost:${PORT}/`)).ok) return true; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
};
if (!(await up())) { console.error('smoke: preview server did not start'); process.exit(1); }

const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
// No network beyond the preview server: keeps the run hermetic and fast.
await page.route((url) => url.hostname !== 'localhost', (route) => route.abort());
await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });
await page.waitForTimeout(2500);

const rendered = await page.evaluate(() => (document.getElementById('root')?.innerText || '').trim().length);
const title = await page.title();
await browser.close();

let failed = false;
if (errors.length) { failed = true; console.error('✗ uncaught page errors:\n  ' + errors.join('\n  ')); }
else console.log('✓ no uncaught page errors while booting');
if (!rendered) { failed = true; console.error('✗ #root is empty — nothing rendered'); }
else console.log(`✓ rendered ${rendered} characters into #root`);
if (!/SFGL/.test(title)) { failed = true; console.error(`✗ unexpected title: ${title}`); }
else console.log(`✓ title: ${title}`);
process.exit(failed ? 1 : 0);
