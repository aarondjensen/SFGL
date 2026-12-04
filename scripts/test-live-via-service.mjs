// Contract for api/_live.js: the golf-data /live response must come out in the shape RostersView reads
// from /api/live, and an unusable service response must yield null so api/live.js falls back to its scrape.
import { mapServiceLive, fetchServiceLive } from '../api/_live.js';

let passed = 0, failed = 0;
const check = (name, ok) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}`); ok ? passed++ : failed++; };

const svc = {
  event: { id: '1', name: 'Hero World Challenge', state: 'in' },
  players: [
    { name: 'A', score: '-7', totalScore: -7, position: '1', thru: '9', teeTime: null, isCut: false, isWD: false },
    { name: 'B', score: '-6', totalScore: -6, position: '2', thru: '', teeTime: '2026-12-04T17:25:00.000Z', isCut: false, isWD: false },
    { name: 'C', score: 'E', totalScore: 0, position: 'CUT', thru: '', teeTime: null, isCut: true, isWD: false },
    { name: 'D', score: null, totalScore: null, position: '', thru: '', teeTime: null, isCut: false, isWD: false },
    { name: 'E', score: '+1', totalScore: 1, position: 'T9', thru: 'F', teeTime: null, isCut: false, isWD: false },
  ],
};

console.log('── mapServiceLive ──');
const m = mapServiceLive(svc);
const by = Object.fromEntries(m.players.map((p) => [p.name, p]));
check('state and tournament name carry over', m.state === 'in' && m.tournamentName === 'Hero World Challenge');
check('hole number passes through as a string', by.A.thru === '9');
check('not-started player gets an ET tee-time string', by.B.thru === '12:25 PM');
check('cut player keeps isCut and CUT position', by.C.isCut === true && by.C.position === 'CUT');
check('missing total becomes E / 0, as the scrape did', by.D.score === 'E' && by.D.totalScore === 0 && by.D.thru === '');
check('finished player is F', by.E.thru === 'F');
check('exposes exactly the fields RostersView reads',
  Object.keys(by.A).sort().join() === 'isCut,isWD,name,position,score,thru,totalScore');

console.log('── fetchServiceLive falls back (null) when unusable ──');
const ok = (j) => async () => ({ ok: true, json: async () => j });
check('usable response is returned', (await fetchServiceLive('https://x', ok(svc)))?.players.length === 5);
check('HTTP error -> null', (await fetchServiceLive('https://x', async () => ({ ok: false }))) === null);
check('network error -> null', (await fetchServiceLive('https://x', async () => { throw new Error('boom'); })) === null);
check('no players -> null', (await fetchServiceLive('https://x', ok({ event: { name: 'T', state: 'pre' }, players: [] }))) === null);
check('no event name -> null', (await fetchServiceLive('https://x', ok({ event: {}, players: svc.players }))) === null);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
