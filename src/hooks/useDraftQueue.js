// src/hooks/useDraftQueue.js
// ============================================================================
// A manager's draft queue: the players they want, in the order they want them.
//
// Stored on THIS DEVICE (localStorage), not in Firestore. A queue in Firestore
// would have to live on the team document or a new collection, and either needs
// a firestore.rules change that has to be deployed by hand against rules this
// repo documents as "the intended model, not a verified export". The cost of
// local storage is that the queue does not follow a manager to another device;
// the Queue tab says so. If that matters in practice, moving it is contained to
// this file.
//
// Keyed by season AND team so a commissioner viewing as another team, or a
// shared phone, never reads someone else's list.
// ============================================================================

import { useState, useCallback } from 'react';
import { queueAdd, queueRemove, queueMove } from '../../api/_draft.js';
import { namesMatch } from '../../api/_playerNames.js';

const keyFor = (season, teamId) => `sfgl:draftQueue:${season}:${teamId}`;

const load = (key) => {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(parsed) ? parsed.filter(n => typeof n === 'string') : [];
  } catch { return []; }
};

export const useDraftQueue = (season, teamId) => {
  const key = season && teamId ? keyFor(season, teamId) : null;
  // Held with the key it was loaded for, so a different team or season reads
  // its own list on the very render it changes — no effect, no flash of the
  // previous team's queue.
  const [store, setStore] = useState(() => ({ key, queue: key ? load(key) : [] }));
  const queue = store.key === key ? store.queue : (key ? load(key) : []);

  const commit = useCallback((next) => {
    setStore({ key, queue: next });
    if (!key) return;
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* private mode: in-memory only */ }
  }, [key]);

  return {
    queue,
    has: (name) => queue.some(n => namesMatch(n, name)),
    add: (name) => commit(queueAdd(queue, name)),
    remove: (name) => commit(queueRemove(queue, name)),
    move: (index, delta) => commit(queueMove(queue, index, delta)),
    toggle: (name) => commit(queue.some(n => namesMatch(n, name)) ? queueRemove(queue, name) : queueAdd(queue, name)),
  };
};
