// src/pages/stats/PlayerExplorer.jsx — every start by one golfer, across all seasons.
//
// WHAT IS READ: history_players once (name + seasons, a small doc per golfer) to
// search, then ONE query on history_lines with where('playerId','==',id) for the
// chosen golfer. The ~9,300-line collection is never loaded whole.
//
// Search identity goes through searchPlayers -> namesMatch (api/_playerNames.js);
// names in lines are ESPN's spelling, with the workbook's spelling in sheetName.
// Lines the importer could not tie to an ESPN id (playerId null, ~2%) cannot be
// found by an id query and so are absent here — said on screen, not hidden.

import { useState, useMemo } from 'react';
import { historyApi } from '../../api/historyApi';
import { playerCareer, startsTimeline, searchPlayers, spellings } from '../../../api/_historyStats.js';
import { activatable } from '../../utils/a11y.js';
import { theme, colors, fonts, fontSize, white } from '../../theme.js';
import { money, cell, muted, useLoaded } from './helpers.js';
import { Row, SectionTitle } from './shared.jsx';

const Stat = ({ label, value }) => (
  <div style={{ flex: '1 1 70px', textAlign: 'center' }}>
    <div style={{ ...cell, color: colors.textPrimary, fontWeight: 700 }}>{value}</div>
    <div style={muted}>{label}</div>
  </div>
);

const Totals = ({ t }) => (
  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, rowGap: 10 }}>
    <Stat label="starts" value={t.starts} />
    <Stat label="played" value={t.played} />
    <Stat label="cuts" value={t.cuts} />
    <Stat label="wins" value={t.wins} />
    <Stat label="top 10" value={t.top10} />
    <Stat label="earnings" value={money(t.earnings)} />
    <Stat label="bonuses" value={money(t.bonus)} />
    <Stat label="value" value={money(t.value)} />
  </div>
);

export const PlayerExplorer = ({ selectedId, onSelect }) => {
  const [text, setText] = useState('');
  const players = useLoaded('players', historyApi.players);
  const matches = useMemo(() => searchPlayers(players.data ?? [], text), [players.data, text]);
  const lines = useLoaded(selectedId ?? null, () => historyApi.playerLines(selectedId));
  const events = useLoaded(selectedId ? 'events' : null, historyApi.allEvents);

  const player = players.data?.find(p => p.id === selectedId) ?? null;
  const career = useMemo(() => (lines.data ? playerCareer(lines.data) : null), [lines.data]);
  const timeline = useMemo(() => (lines.data ? startsTimeline(lines.data) : []), [lines.data]);
  // Event names come from history_events; until they land the sheet's tab name stands in.
  const eventNames = useMemo(() => new Map((events.data ?? []).map(e => [e.id, e.espn?.name ?? e.tab])), [events.data]);
  const spell = useMemo(() => (player && lines.data ? spellings(lines.data, player.name) : []), [player, lines.data]);

  return (
    <div>
      <input
        type="search" value={text} onChange={e => setText(e.target.value)} placeholder="Search a golfer…"
        aria-label="Search a golfer" style={{ ...theme.input, marginBottom: 8 }}
      />
      {players.loading && <div style={theme.emptyState}>Loading golfers…</div>}
      {players.error && <div style={theme.emptyState}>Could not read the golfer list. The history_* read rules must be published.</div>}

      {text.trim().length >= 2 && players.data && matches.length === 0 && <div style={muted}>No golfer matches “{text.trim()}”.</div>}
      {matches.map(p => (
        <Row key={p.id} gold={p.id === selectedId} {...activatable(() => { onSelect(p.id); setText(''); }, { label: `Show ${p.name}` })}>
          <span style={{ ...cell, flex: 1, color: colors.textPrimary, cursor: 'pointer' }}>{p.name}</span>
          <span style={muted}>{p.seasons?.length ?? 0} seasons</span>
        </Row>
      ))}

      {!selectedId && !text && <div style={{ ...muted, padding: '18px 4px' }}>Search a golfer to see every start the league has had with him, 2015–2026.</div>}

      {selectedId && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontFamily: fonts.sans, fontSize: fontSize.xl, fontWeight: 700, color: colors.textGold }}>{player?.name ?? '…'}</div>
          {spell.length > 1 && <div style={muted}>Also spelled: {spell.join(' · ')}</div>}
          {lines.loading && <div style={theme.emptyState}>Loading starts…</div>}
          {lines.error && <div style={theme.emptyState}>Could not load this golfer’s starts.</div>}
          {career && career.total.starts === 0 && <div style={theme.emptyState}>No lineup has started this golfer.</div>}
          {career && career.total.starts > 0 && (
            <>
              <SectionTitle>Career, all managers</SectionTitle>
              <Row><Totals t={career.total} /></Row>

              <SectionTitle>By manager</SectionTitle>
              {career.pairs.map(p => (
                <Row key={p.managerId ?? p.manager} style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ ...cell, color: colors.textPrimary, fontWeight: 700 }}>{p.manager}</span>
                    <span style={muted}>{p.seasons[0]}{p.seasons.length > 1 && `–${p.seasons.at(-1)}`} · {p.seasons.length} season{p.seasons.length > 1 ? 's' : ''}</span>
                  </div>
                  <Totals t={p} />
                </Row>
              ))}

              <SectionTitle>Every start</SectionTitle>
              {timeline.map(l => (
                <Row key={`${l.eventId}-${l.managerId}`}>
                  <span style={{ ...cell, width: 34, color: colors.textGold, fontWeight: 700 }}>{l.season}</span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ ...cell, color: colors.textPrimary }}>{eventNames.get(l.eventId) ?? l.tab}</span>
                    {l.major && <span style={{ ...muted, color: colors.textGold, marginLeft: 5 }}>MAJOR</span>}
                    <span style={{ ...muted, display: 'block' }}>
                      {l.manager} · {l.teamLabel}
                      {l.teamForfeit && <span style={{ color: colors.danger }}> · team forfeited</span>}
                      {l.status === 'not-in-field' && ' · not in field'}
                    </span>
                  </span>
                  <span style={{ textAlign: 'right' }}>
                    <span style={{ ...cell, color: colors.textPrimary }}>{l.status === 'STATUS_CUT' ? 'CUT' : l.status === 'STATUS_MDF' ? 'MDF' : (l.pos ?? '—')}</span>
                    <span style={{ ...cell, color: colors.earningsGreen, marginLeft: 8 }}>{money(l.value)}</span>
                    <span style={{ ...muted, display: 'block' }}>
                      earned {money(l.earnings)}{(l.bonusTotal ?? 0) > 0 && ` + ${money(l.bonusTotal)} bonus`}
                    </span>
                  </span>
                </Row>
              ))}
              <div style={{ ...muted, marginTop: 6, borderTop: `1px solid ${white(0.06)}`, paddingTop: 6 }}>
                Value is earnings plus round-leader bonuses (the workbook’s figure where it survived, otherwise rebuilt from ESPN).
                A cut zeroes earnings but keeps bonuses. Lineup entries whose name never matched an ESPN id are not attached to any golfer here.
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
