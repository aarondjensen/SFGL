// Fails if api/_playerNames.js has drifted from golf-data's canonical lib/playerNames.js.
// The two files must be identical apart from the module syntax (ESM `export` here, CommonJS there) and header.
// Usage: node scripts/check-name-sync.mjs <path to golf-data/lib/playerNames.js>
import { readFileSync } from 'node:fs'

const [, , canonicalPath] = process.argv
if (!canonicalPath) { console.error('Usage: node scripts/check-name-sync.mjs <golf-data/lib/playerNames.js>'); process.exit(2) }

const body = src => src
  .replace(/\r/g, '')
  .split('\n')
  .filter(l => !/^\/\/ lib\/playerNames\.js|^\/\/ Ported unchanged|^\/\/ Apps that cannot call|^\/\/ then re-copy|^\/\/\s*$/.test(l))
  .map(l => l.replace(/^export (?=function|const|class)/, ''))
  .filter(l => !/^(export \{|module\.exports)/.test(l))
  .join('\n')
  .trim()

const mine = body(readFileSync(new URL('../api/_playerNames.js', import.meta.url), 'utf8'))
const theirs = body(readFileSync(canonicalPath, 'utf8'))
if (mine === theirs) { console.log('api/_playerNames.js matches golf-data (canonical).'); process.exit(0) }
const a = mine.split('\n'), b = theirs.split('\n')
const i = a.findIndex((l, k) => l !== b[k])
console.error(`Drift from golf-data at line ~${i + 1}:\n  sfgl:      ${a[i]}\n  golf-data: ${b[i]}\nChange golf-data/lib/playerNames.js first, then re-copy here.`)
process.exit(1)
