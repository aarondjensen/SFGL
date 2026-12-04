// src/pages/GuideView.jsx
// ============================================================================
// "How it works" — the rules a manager otherwise learns by getting them wrong.
//
// Every number here is READ from settings or from the shared rule modules, never
// retyped, so the page cannot disagree with what the app actually enforces when
// the commissioner changes a setting. If a rule is not derivable from a shared
// constant or a setting, it does not belong on this page.
// ============================================================================
import { theme, colors, fonts, fontSize, SWINGS } from '../theme.js';
import { BONUSES_REGULAR, BONUSES_MAJOR, maxLimitedStarts } from '../../api/_rules.js';
import { waiverCutoff, fmtETTime } from '../../api/_league.js';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const money = (n) => `$${Number(n).toLocaleString('en-US')}`;

const Section = ({ title, children }) => (
  <div style={{ ...theme.card, marginBottom: 14 }}>
    <div style={{ ...theme.sectionHeaderBar }}>
      <span style={theme.sectionTitle}>{title}</span>
    </div>
    <div style={{
      padding: '12px 16px 14px', fontFamily: fonts.sans, fontSize: fontSize.md,
      lineHeight: 1.55, color: colors.textPrimary,
      display: 'flex', flexDirection: 'column', gap: 8,
    }}>
      {children}
    </div>
  </div>
);

export const GuideView = ({ settings = {} }) => {
  const lineupSize = settings.lineupSize ?? 5;
  const cutoff = waiverCutoff(settings);
  const feeFA = settings.feeFA ?? 1;
  const feeWaiver = settings.feeWaiver ?? 2;
  const reg = BONUSES_REGULAR;
  const maj = BONUSES_MAJOR;

  return (
    <div>
      <div style={{ ...theme.bodyText, color: colors.textSecondary, marginBottom: 12 }}>
        How the league works, using this season’s current settings.
      </div>

      <Section title="Lineups">
        <div>
          Each tournament week you set <strong>{lineupSize}</strong> starters from your roster
          (Rosters tab, then Edit lineup). Some events also allow one backup, which covers a
          starter who withdraws.
        </div>
        <div>
          Your starters’ PGA Tour earnings that week are your score. Lineups lock at the
          tournament’s lock time.
        </div>
      </Section>

      <Section title="Round-leader bonuses">
        <div>Having the round leader in your lineup adds a bonus after rounds 1, 2 and 3:</div>
        <div>Regular events: {money(reg.round1)} · {money(reg.round2)} · {money(reg.round3)}</div>
        <div>Majors: {money(maj.round1)} · {money(maj.round2)} · {money(maj.round3)}</div>
      </Section>

      <Section title="Swings">
        <div>
          The season is split into swings: {SWINGS.join(', ')}. Each swing has its own standings
          and pot.
        </div>
      </Section>

      <Section title="Free agents and waivers">
        <div>
          Free-agent adds cost <strong>{money(feeFA)}</strong> and happen immediately while the
          window is open.
        </div>
        <div>
          Waiver claims cost <strong>{money(feeWaiver)}</strong>. Claims are processed{' '}
          <strong>{DAYS[cutoff.day]} at {fmtETTime(cutoff.hour, cutoff.minute)} ET</strong>. When
          two managers claim the same player, the manager with fewer season earnings wins.
        </div>
      </Section>

      <Section title="Limited players">
        <div>
          A limited player can start at most <strong>{maxLimitedStarts(settings)}</strong> times
          per season. The badge beside their name shows how many starts are used.
        </div>
      </Section>

      <Section title="Time">
        <div>Every deadline and window in the league is in Eastern Time.</div>
      </Section>
    </div>
  );
};

export default GuideView;
