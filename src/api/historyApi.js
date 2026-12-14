// src/api/historyApi.js — read side of the league-history database
// (history_* collections; layout and writer in api/_history.js). Read-only by
// firestore.rules: nothing in the browser can write these.
import { collection, getDocs, query, where } from 'firebase/firestore';
import { db } from './_init';
import { HISTORY_COLLECTIONS as C } from '../../api/_history.js';

const all = async (name, ...constraints) => {
  const snap = await getDocs(constraints.length ? query(collection(db, name), ...constraints) : collection(db, name));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};

// Every event doc (2015-2026, ~300 small docs) is read once per page load and
// shared by the explorer (event names) and the manager page (event totals).
// A failed read is not cached, so a retry after the rules are published works.
let eventsPromise = null;

// Query patterns, and why none needs a composite index: every read below is one
// equality filter on a single field (season, playerId, managerId) or a whole
// small collection. Firestore auto-creates single-field indexes, and nothing
// here sorts server-side (sorting happens in JS, where a missing field cannot
// drop a document); scripts/test-history.mjs fails if a server-side order appears.
export const historyApi = {
  /** The league's record book, one doc per year 2011-2026. */
  records: () => all(C.records),
  /** Earnings per swing per team, 2013-2026. */
  swings: () => all(C.swings),
  /** One season's tournaments (2015+), each with every team's total. */
  events: (season) => all(C.events, where('season', '==', Number(season))),
  /** Every tournament 2015-2026, cached for the page's lifetime. */
  allEvents: () => {
    if (!eventsPromise) eventsPromise = all(C.events).catch(e => { eventsPromise = null; throw e; });
    return eventsPromise;
  },
  /** Identity docs for every golfer who has appeared in a lineup (name + seasons). */
  players: () => all(C.players),
  /** One golfer's starts across every season. Never the whole ~9,300-line collection. */
  playerLines: (playerId) => all(C.lines, where('playerId', '==', String(playerId))),
  /** One manager's lineup lines (favourite golfers), ~1,900 docs; loaded only on that manager's page. */
  managerLines: (managerId) => all(C.lines, where('managerId', '==', String(managerId))),
  /** A season's draft picks, final rosters and add/drops. */
  draft: (season) => all(C.drafts, where('season', '==', Number(season))),
  rosters: (season) => all(C.rosters, where('season', '==', Number(season))),
  transactions: (season) => all(C.transactions, where('season', '==', Number(season))),
};
