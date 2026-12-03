// scripts/run-tests.mjs — run every scripts/test-*.mjs and print a summary.
// The scripts are plain Node programs (no runner); this just discovers them,
// runs each in its own process, and exits non-zero if any did.
//
//   npm test            (build first: test-bundle-budget reads dist/)
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const files = readdirSync('scripts').filter((f) => /^test-.*\.mjs$/.test(f)).sort();
const failed = [];
for (const f of files) {
  const r = spawnSync(process.execPath, [`scripts/${f}`], { encoding: 'utf8' });
  const ok = r.status === 0;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${f}`);
  if (!ok) { failed.push(f); console.log((r.stdout + r.stderr).split('\n').slice(-15).join('\n')); }
}
console.log(`\n${files.length - failed.length}/${files.length} test scripts passed`);
process.exit(failed.length ? 1 : 0);
