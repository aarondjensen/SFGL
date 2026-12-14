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

export const historyApi = {
  /** The league's record book, one doc per year 2011-2026. */
  records: () => all(C.records),
  /** Earnings per swing per team, 2013-2026. */
  swings: () => all(C.swings),
  /** One season's tournaments (2015+), each with every team's total. */
  events: (season) => all(C.events, where('season', '==', Number(season))),
};
