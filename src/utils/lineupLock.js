// Rules for the lineup-lock pill (src/components/LineupLockPill.jsx), kept out of
// the component file so they can be tested without a DOM.
import { isLineupEditingOpen, msUntilLineupLock, formatLockCountdown } from './index.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const URGENT_MS = 3 * 60 * 60 * 1000;

// Pure, so the rules can be tested without a DOM.
export function lockPillState({ tournament, team, lineupSize = 5, nowMs = Date.now(), editingOpen }) {
  if (!tournament || !team || tournament.completed || tournament.processedAt) return null;
  const open = editingOpen ?? isLineupEditingOpen(tournament);
  if (!open) return null;
  const ms = msUntilLineupLock(tournament, nowMs);
  if (ms === null || ms <= 0) return null;

  const have = Array.isArray(team.lineup) ? team.lineup.length : 0;
  const complete = have >= lineupSize;
  if (complete && ms >= DAY_MS) return null;

  const urgent = ms < URGENT_MS;
  const label = have === 0 ? 'Lineup not set'
    : complete ? 'Lineup set'
    : `Lineup ${have}/${lineupSize}`;
  return { label, countdown: formatLockCountdown(ms), urgent, complete };
}

