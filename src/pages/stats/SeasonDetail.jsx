// src/pages/stats/SeasonDetail.jsx — one season's draft board, final rosters and
// transaction log (history_drafts / history_rosters / history_transactions).
//
// Each sub-tab runs its own single-field `season ==` query, only when opened.
// Limits shown on screen rather than hidden:
//  - 2020's draft was a round grid with no overall order, so it lists round and
//    manager only.
//  - The draft's keeper flag is only set in the source for some seasons; roster
//    stars (keeper years) are the fuller record.
//  - "x of y" starts exist only for seasons whose workbook recorded them.

import { useMemo } from 'react';
import { historyApi } from '../../api/historyApi';
import { draftBoard, rosterRows, transactionLog } from '../../../api/_historyStats.js';
import { activatable } from '../../utils/a11y.js';
import { TeamName } from '../../components/TeamName';
import { theme, colors } from '../../theme.js';
import { cell, muted, useLoaded } from './helpers.js';
import { Row, SectionTitle } from './shared.jsx';

const Status = ({ state, what }) => (
  <>
    {state.loading && <div style={theme.emptyState}>Loading {what}…</div>}
    {state.error && <div style={theme.emptyState}>Could not load {what}.</div>}
  </>
);

const Name = ({ name, playerId, onOpenPlayer, suffix }) => (name ? (
  <span style={{ ...cell, color: colors.textPrimary }} {...(playerId ? activatable(() => onOpenPlayer(playerId), { label: `Open ${name}` }) : {})}>
    {name}{suffix}
  </span>
) : <span style={muted}>—</span>);

export const DraftTab = ({ season, onOpenPlayer }) => {
  const state = useLoaded(`draft-${season}`, () => historyApi.draft(season));
  const board = useMemo(() => (state.data ? draftBoard(state.data) : null), [state.data]);
  return (
    <div>
      <Status state={state} what={`the ${season} draft`} />
      {board && board.rounds.length === 0 && <div style={theme.emptyState}>No draft recorded for {season}.</div>}
      {board && !board.ordered && board.rounds.length > 0 && (
        <div style={{ ...muted, marginBottom: 6 }}>The {season} draft was a round grid: picks have a round and a manager but no overall order.</div>
      )}
      {board?.rounds.map(r => (
        <div key={r.round}>
          <SectionTitle>Round {r.round}</SectionTitle>
          {r.picks.map(p => (
            <Row key={p.id}>
              <span style={{ ...cell, width: 26, color: colors.textGold, fontWeight: 700 }}>{p.overall ?? '·'}</span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <Name name={p.name} playerId={p.playerId} onOpenPlayer={onOpenPlayer} suffix={p.keeper ? ' ★' : ''} />
                {p.keeper ? <span style={{ ...muted, color: colors.textGold, marginLeft: 5 }}>KEEPER</span> : null}
              </span>
              <span style={muted}>{p.team}</span>
            </Row>
          ))}
        </div>
      ))}
      {board && board.keepers === 0 && board.rounds.length > 0 && (
        <div style={{ ...muted, marginTop: 8 }}>The source draft sheet marks no keepers for {season}; see Rosters for keeper stars.</div>
      )}
    </div>
  );
};

export const RostersTab = ({ season, onOpenPlayer }) => {
  const state = useLoaded(`rosters-${season}`, () => historyApi.rosters(season));
  const rows = useMemo(() => (state.data ? rosterRows(state.data) : []), [state.data]);
  const anyStarts = rows.some(r => r.hasStarts);
  return (
    <div>
      <Status state={state} what={`the ${season} rosters`} />
      {rows.map(r => (
        <div key={r.id}>
          <SectionTitle>{r.manager} · <TeamName name={r.teamLabel} /></SectionTitle>
          {r.players.map(p => (
            <Row key={`${p.playerId ?? p.name}`}>
              <span style={{ flex: 1, minWidth: 0 }}>
                <Name name={p.name} playerId={p.playerId} onOpenPlayer={onOpenPlayer} />
                {p.keeper > 0 && <span style={{ ...muted, color: colors.textGold, marginLeft: 5 }}>{'★'.repeat(p.keeper)}</span>}
              </span>
              {Array.isArray(p.starts) && <span style={muted}>{p.starts[0]} of {p.starts[1]} starts</span>}
            </Row>
          ))}
        </div>
      ))}
      {rows.length > 0 && (
        <div style={{ ...muted, marginTop: 8 }}>
          Final rosters only, not week by week. ★ = keeper years of service.
          {!anyStarts && ` “x of y” starts were not recorded for ${season}.`}
        </div>
      )}
    </div>
  );
};

export const MovesTab = ({ season, onOpenPlayer }) => {
  const state = useLoaded(`moves-${season}`, () => historyApi.transactions(season));
  const log = useMemo(() => (state.data ? transactionLog(state.data) : null), [state.data]);
  return (
    <div>
      <Status state={state} what={`the ${season} transactions`} />
      {log && log.rows.length === 0 && <div style={theme.emptyState}>No transactions recorded for {season}.</div>}
      {log && log.rows.length > 0 && (
        <>
          <Row gold>
            <span style={{ ...cell, flex: 1, color: colors.textPrimary }}>{log.rows.length} moves · ${log.totalFees} in recorded fees</span>
            <span style={muted}>{log.byManager.map(m => `${m.manager.split(' ')[0]} ${m.moves}/$${m.fees}`).join(' · ')}</span>
          </Row>
          <div style={{ ...muted, marginBottom: 6 }}>A “—” fee means the workbook recorded none for that move; a “—” player is a one-sided add or drop.</div>
          {log.rows.map(t => (
            <Row key={t.id}>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ ...cell, color: colors.earningsGreen }}>+ </span>
                <Name name={t.add} playerId={t.addId} onOpenPlayer={onOpenPlayer} />
                <span style={{ ...cell, color: colors.danger, marginLeft: 8 }}>− </span>
                <Name name={t.drop} playerId={t.dropId} onOpenPlayer={onOpenPlayer} />
                <span style={{ ...muted, display: 'block' }}>{t.manager} · {t.event}</span>
              </span>
              <span style={{ ...cell, color: colors.textPrimary }}>{t.fee != null ? `$${+t.fee.toFixed(2)}` : '—'}</span>
            </Row>
          ))}
        </>
      )}
    </div>
  );
};
