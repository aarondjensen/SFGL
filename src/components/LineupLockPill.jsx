// src/components/LineupLockPill.jsx
// ============================================================================
// "Lineup locks in 5h 12m" — the weekly deadline, on every tab.
//
// The most consequential thing a manager does each week is set a lineup before
// it locks, and until now the only prompts were a push notification (opt-in)
// and the Rosters tab itself. This sits in the sticky shell so it is on screen
// wherever the manager happens to be, and tapping it goes straight to their
// lineup.
//
// It stays quiet when there is nothing to do: shown only while editing is open
// AND (the lineup is missing/incomplete OR the lock is under 24 hours away).
// A manager with a full lineup and three days to spare sees nothing.
// ============================================================================
import { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';
import { colors, fonts, fontSize, amber, red, white } from '../theme.js';
import { lockPillState } from '../utils/lineupLock';

export const LineupLockPill = ({ tournament, team, lineupSize, onOpen }) => {
  // Re-render every 30s so the countdown moves; cheap, and the pill is tiny.
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick(n => n + 1), 30_000);
    return () => clearInterval(id);
  }, []);

  const s = lockPillState({ tournament, team, lineupSize });
  if (!s) return null;

  const tone = s.complete ? white(0.7) : (s.urgent ? colors.danger : colors.warning);
  const bg = s.complete ? white(0.05) : (s.urgent ? red(0.12) : amber(0.12));
  const border = s.complete ? white(0.15) : (s.urgent ? red(0.4) : amber(0.4));

  return (
    <div style={{ maxWidth: 720, margin: '0 auto', padding: '6px 16px 8px' }}>
      <button
        onClick={onOpen}
        aria-label={`${s.label}. Lineups lock in ${s.countdown}. Open your lineup.`}
        style={{
          display: 'flex', alignItems: 'center', gap: 8, width: '100%', minHeight: 36,
          padding: '8px 12px', borderRadius: 4, cursor: 'pointer',
          background: bg, border: `1px solid ${border}`, color: tone,
          fontFamily: fonts.sans, fontSize: fontSize.base, textAlign: 'left',
        }}
      >
        <Clock style={{ width: 15, height: 15, flexShrink: 0 }} aria-hidden="true" />
        <span style={{ flex: 1, minWidth: 0 }}>
          <strong style={{ fontWeight: 700 }}>{s.label}</strong> · locks in {s.countdown}
        </span>
        <span style={{ fontSize: fontSize.caption, letterSpacing: 0.4, textTransform: 'uppercase' }}>
          {s.complete ? 'View' : 'Set lineup'}
        </span>
      </button>
    </div>
  );
};
