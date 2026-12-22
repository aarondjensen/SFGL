// Guards against a dependency that loads here but crashes the serverless functions on Vercel.
//
// firebase-admin 14 pulled in jwks-rsa 4 -> jose (ES-module-only), loaded via require(). Node 22+
// locally can require() an ES module, so lint, build and every other test passed; Vercel's runtime
// cannot, so every /api/cron and /api/push invocation died at import with ERR_REQUIRE_ESM
// (FUNCTION_INVOCATION_FAILED) and cron-job.org disabled the job after 26 failures.
//
// --no-experimental-require-module makes this Node behave like Vercel: a CommonJS dependency that
// require()s an ES module fails here too. Each entry point is imported in a fresh process.
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const env = {
  ...process.env,
  CRON_SECRET: 'test',
  FIREBASE_SERVICE_ACCOUNT: JSON.stringify({
    type: 'service_account', project_id: 'test', private_key: privateKey, client_email: 'test@test.iam.gserviceaccount.com',
  }),
};

let failed = 0;
for (const file of ['api/cron.js', 'api/push.js']) {
  const code = `import(${JSON.stringify(join(root, file))}).then(() => process.exit(0), (e) => { console.error(e?.stack || e); process.exit(1); })`;
  const r = spawnSync(process.execPath, ['--no-experimental-require-module', '-e', code], { env, encoding: 'utf8', cwd: root });
  if (r.status === 0) console.log(`ok   ${file} loads without require(esm)`);
  else { failed++; console.error(`FAIL ${file} does not load:\n${(r.stderr || '').split('\n').slice(0, 6).join('\n')}`); }
}
process.exit(failed ? 1 : 0);
