// src/pages/stats/shared.jsx — small components the Stats page's tabs share.
import { colors, fonts, fontSize, white } from '../../theme.js';

export const Row = ({ children, gold, ...rest }) => (
  <div {...rest} style={{
    display: 'flex', alignItems: 'center', gap: 8, padding: '9px 11px', marginBottom: 3, borderRadius: 4,
    background: gold ? white(0.05) : white(0.025), border: `1px solid ${gold ? white(0.14) : colors.borderSubtle}`,
    ...rest.style,
  }}>
    {children}
  </div>
);

export const SectionTitle = ({ children }) => (
  <div style={{
    fontFamily: fonts.sans, fontSize: fontSize.caption, fontWeight: 700, letterSpacing: '1.5px',
    textTransform: 'uppercase', color: colors.textGold, margin: '14px 0 6px',
  }}>{children}</div>
);

// Pill-style switcher used by the page tabs and the season sub-tabs.
export const Pills = ({ items, value, onChange, small }) => (
  <div style={{ display: 'flex', gap: 2, padding: 3, background: white(0.04), border: `1px solid ${white(0.1)}`, borderRadius: 10 }}>
    {items.map(([id, label]) => {
      const active = value === id;
      return (
        <button key={id} type="button" onClick={() => onChange(id)} style={{
          flex: 1, padding: small ? '5px 0' : '7px 0', borderRadius: 8,
          background: active ? white(0.08) : 'transparent',
          border: active ? `1px solid ${white(0.18)}` : '1px solid transparent',
          fontFamily: fonts.sans, fontSize: small ? fontSize.xs : fontSize.caption, fontWeight: 700,
          letterSpacing: '0.6px', textTransform: 'uppercase',
          color: active ? colors.textPrimary : colors.textMuted, cursor: 'pointer',
        }}>{label}</button>
      );
    })}
  </div>
);

