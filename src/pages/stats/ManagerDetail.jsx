// src/pages/stats/ManagerDetail.jsx — one manager's whole history.
//
// Season rows, head-to-head and best/worst events come from records + swings +
// events (already small, events cached by historyApi). Favourite golfers need
// that manager's lineup lines (~1,900 docs, one where('managerId','==',id)
// query) so they load after, on this page only, and the rest renders without
// waiting for them.
//
// 2015 caveat: the published Swings row for Josh Fano is $1,000,000 under the
// season workbook and an ESPN rebuild (a typo in the source). It is shown as
// published and footnoted wherever it feeds a number — see SWING_QUIRKS.

import { useMemo } from 'react';
import { historyApi } from '../../api/historyApi';
import { managerProfile, favouriteGolfers, SWING_QUIRKS } from '../../../api/_historyStats.js';
import { activatable } from '../../utils/a11y.js';
import { TeamName } from '../../components/TeamName';
import { theme, colors, fonts, fontSize } from '../../theme.js';
import { money, cell, muted, useLoaded } from './helpers.js';
import { Row, SectionTitle } from './shared.jsx';

const rec = r => `${r.w}–${r.l}${r.t ? `–${r.t}` : ''}`;
const ord = n => (n == null ? '—' : n);

export const ManagerDetail = ({ managerId, records, swings, onBack, onOpenPlayer }) => {
  const events = useLoaded('events', historyApi.allEvents);
  const lines = useLoaded(managerId, () => historyApi.managerLines(managerId));

  const profile = useMemo(
    () => managerProfile(managerId, records, swings, events.data ?? []),
    [managerId, records, swings, events.data],
  );
  const favourites = useMemo(() => (lines.data ? favouriteGolfers(lines.data, 10) : []), [lines.data]);
  const quirk = Object.values(SWING_QUIRKS).find(q => q.managerId === managerId);
  const anyQuirkSeen = profile.seasons.some(s => s.quirk) || profile.h2h.some(h => h.quirk);

  return (
    <div>
      <button type="button" onClick={onBack} style={{ ...theme.btnSecondary, marginBottom: 10 }}>← All managers</button>
      <div style={{ fontFamily: fonts.sans, fontSize: fontSize.xl, fontWeight: 700, color: colors.textGold }}>{profile.manager}</div>

      <SectionTitle>Season by season</SectionTitle>
      {profile.seasons.map(s => (
        <Row key={s.season} gold={s.champion}>
          <span style={{ ...cell, width: 34, color: colors.textGold, fontWeight: 700 }}>{s.season}</span>
          <span style={{ flex: 1, minWidth: 0 }}>
            <span style={{ ...cell, color: colors.textPrimary }}>
              {s.teamLabel ? <TeamName name={s.teamLabel} /> : 'Team name not in the record book'}
            </span>
            {s.champion && <span style={{ ...muted, color: colors.textGold, marginLeft: 5 }}>CHAMPION</span>}
            {s.west != null && (
              <span style={{ ...muted, display: 'block' }}>
                W {money(s.west)} · Sp {money(s.spring)} · Su {money(s.summer)} · F {money(s.fall)}
              </span>
            )}
            <span style={{ ...muted, display: 'block' }}>
              {s.eventWins ?? '—'} event win{s.eventWins === 1 ? '' : 's'}
              {s.nonStartWins ? ` (${s.nonStartWins} from non-starters)` : ''}
              {s.quirk && <span style={{ color: colors.warning }}> · see 2015 note</span>}
            </span>
          </span>
          <span style={{ textAlign: 'right' }}>
            <span style={{ ...cell, color: colors.earningsGreen }}>{s.total != null ? money(s.total) : '—'}</span>
            <span style={{ ...muted, display: 'block' }}>place {ord(s.place)}</span>
          </span>
        </Row>
      ))}
      <div style={muted}>2011–12 are record-book results only: finish and wins, no earnings table survives.</div>

      <SectionTitle>Head-to-head</SectionTitle>
      {profile.h2h.map(h => (
        <Row key={h.managerId}>
          <span style={{ ...cell, flex: 1, color: colors.textPrimary }}>vs {h.manager}{h.quirk && <span style={{ color: colors.warning }}> *</span>}</span>
          <span style={{ textAlign: 'right' }}>
            <span style={{ ...cell, color: colors.textPrimary }}>{rec(h.seasons)}</span>
            <span style={{ ...muted, display: 'block' }}>seasons</span>
          </span>
          <span style={{ textAlign: 'right', width: 70 }}>
            <span style={{ ...cell, color: colors.textPrimary }}>{rec(h.events)}</span>
            <span style={{ ...muted, display: 'block' }}>events</span>
          </span>
        </Row>
      ))}
      <div style={muted}>
        Seasons compare swing-table totals (2013+); events compare both teams’ totals in the same tournament (2015+). Record is W–L–T for {profile.manager.split(' ')[0]}.
      </div>

      <SectionTitle>Best events</SectionTitle>
      {events.loading && <div style={muted}>Loading events…</div>}
      {events.error && <div style={muted}>Could not load events.</div>}
      {profile.best.map(e => <EventRow key={e.eventId} e={e} />)}
      <SectionTitle>Worst events</SectionTitle>
      {profile.worst.map(e => <EventRow key={e.eventId} e={e} />)}

      <SectionTitle>Favourite golfers</SectionTitle>
      {lines.loading && <div style={muted}>Loading lineups…</div>}
      {lines.error && <div style={muted}>Could not load this manager’s lineups.</div>}
      {favourites.map(g => (
        <Row key={g.playerId ?? g.name} {...(g.playerId ? activatable(() => onOpenPlayer(g.playerId), { label: `Open ${g.name}` }) : {})}>
          <span style={{ flex: 1, minWidth: 0 }}>
            <span style={{ ...cell, color: colors.textPrimary }}>{g.name}</span>
            <span style={{ ...muted, display: 'block' }}>
              {g.starts} starts · {g.wins} win{g.wins === 1 ? '' : 's'} · {g.top10} top 10 · {g.seasons[0]}–{g.seasons.at(-1)}
            </span>
          </span>
          <span style={{ ...cell, color: colors.earningsGreen }}>{money(g.value)}</span>
        </Row>
      ))}

      {anyQuirkSeen && quirk && (
        <div style={{ ...muted, marginTop: 10, color: colors.warning }}>
          * 2015 note: {quirk.note}
        </div>
      )}
    </div>
  );
};

const EventRow = ({ e }) => (
  <Row>
    <span style={{ ...cell, width: 34, color: colors.textGold, fontWeight: 700 }}>{e.season}</span>
    <span style={{ ...cell, flex: 1, minWidth: 0, color: colors.textPrimary }}>
      {e.name}
      {e.major && <span style={{ ...muted, color: colors.textGold, marginLeft: 5 }}>MAJOR</span>}
      {e.forfeit && <span style={{ ...muted, color: colors.danger, marginLeft: 5 }}>forfeit</span>}
    </span>
    <span style={{ ...cell, color: colors.earningsGreen }}>{money(e.total)}</span>
  </Row>
);
