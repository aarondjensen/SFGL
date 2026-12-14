// src/pages/StatsView.jsx
// ============================================================================
// League history: the record book, every manager's career line, and any season
// since 2013 broken down by swing and by event.
//
// WHERE THE NUMBERS COME FROM
// ---------------------------
// history_* collections (api/_history.js), loaded once by scripts/import-
// history.mjs. Champions, finishes, wins and swing totals are the league's own
// PUBLISHED figures and are shown as published; per-event results from 2015 are
// the workbook's values where they survived and an ESPN rebuild where they did
// not. Nothing here writes — firestore.rules makes these collections read-only.
//
// Tabs: Champions, Managers (tap one for their full history), Players (search
// any golfer; one query per golfer) and Seasons (results, draft, rosters, moves).
//
// Two honest limits are shown rather than hidden: earnings cover only 2013+
// (the swing table's range), and an average finish rests on however many years
// the record book has a finish for.
// ============================================================================

import { useState, useEffect, useMemo } from 'react';
import { historyApi } from '../api/historyApi';
import { managerTable, seasonStandings, eventWinner } from '../../api/_historyStats.js';
import { activatable } from '../utils/a11y.js';
import { TeamName } from '../components/TeamName';
import { theme, colors, fontSize } from '../theme.js';
import { money, cell, muted } from './stats/helpers.js';
import { Row, Pills } from './stats/shared.jsx';
import { PlayerExplorer } from './stats/PlayerExplorer.jsx';
import { ManagerDetail } from './stats/ManagerDetail.jsx';
import { DraftTab, RostersTab, MovesTab } from './stats/SeasonDetail.jsx';

const TABS = [['champions', 'Champions'], ['managers', 'Managers'], ['players', 'Players'], ['seasons', 'Seasons']];
const SEASON_TABS = [['results', 'Results'], ['draft', 'Draft'], ['rosters', 'Rosters'], ['moves', 'Moves']];

// ── Champions ───────────────────────────────────────────────────────────────
const ChampionsTab = ({ records }) => {
  const rows = [...records].sort((a, b) => b.season - a.season);
  return (
    <div>
      {rows.map(r => (
        <Row key={r.season}>
          <span style={{ ...cell, width: 40, color: colors.textGold, fontWeight: 700 }}>{r.season}</span>
          <span style={{ flex: 1, minWidth: 0 }}>
            <span style={{ ...cell, color: colors.textPrimary }}><TeamName name={r.champion.teamLabel} /></span>
            <span style={{ ...muted, display: 'block' }}>{r.champion.manager}</span>
          </span>
          <span style={{ textAlign: 'right' }}>
            <span style={{ ...cell, color: colors.earningsGreen }}>{money(r.champion.total)}</span>
            {r.champion.margin != null && <span style={{ ...muted, display: 'block' }}>by {money(r.champion.margin)}</span>}
          </span>
        </Row>
      ))}
    </div>
  );
};

// ── Managers ────────────────────────────────────────────────────────────────
const ManagersTab = ({ records, swings, onOpen }) => {
  const rows = useMemo(() => managerTable(records, swings), [records, swings]);
  return (
    <div>
      {rows.map(m => (
        <Row key={m.managerId} {...activatable(() => onOpen(m.managerId), { label: `Open ${m.manager}` })}>
          <span style={{ flex: 1, minWidth: 0 }}>
            <span style={{ ...cell, color: colors.textPrimary, fontWeight: 700 }}>{m.manager}</span>
            <span style={{ ...muted, display: 'block' }}>
              {m.titleCount ? `${m.titleCount} title${m.titleCount > 1 ? 's' : ''}: ${m.titles.join(', ')}` : 'No titles'}
            </span>
            <span style={{ ...muted, display: 'block' }}>
              {m.eventWins} event wins · {m.nonStartWins} from non-starters
              {m.avgFinish != null && ` · avg finish ${m.avgFinish.toFixed(2)} (${m.finishYears} yrs)`}
            </span>
          </span>
          <span style={{ textAlign: 'right' }}>
            <span style={{ ...cell, color: colors.earningsGreen }}>{money(m.earnings)}</span>
            <span style={{ ...muted, display: 'block' }}>since 2013 ({m.earningsYears} yrs)</span>
            {m.best && <span style={{ ...muted, display: 'block' }}>best {money(m.best.total)} · {m.best.season}</span>}
          </span>
        </Row>
      ))}
    </div>
  );
};

// ── Seasons ─────────────────────────────────────────────────────────────────
const SeasonsTab = ({ records, swings, onOpenPlayer }) => {
  const [sub, setSub] = useState('results');
  const years = useMemo(() => [...new Set(swings.map(w => w.season))].sort((a, b) => b - a), [swings]);
  const [season, setSeason] = useState(years[0] ?? null);
  const [loaded, setLoaded] = useState(null); // { season, events } | { season, error }

  // Events exist from 2015 only; 2013-14 are swing totals alone.
  const wantEvents = season != null && season >= 2015;
  useEffect(() => {
    if (!wantEvents) return undefined;
    let cancelled = false;
    historyApi.events(season)
      .then(events => { if (!cancelled) setLoaded({ season, events: events.sort((a, b) => a.index - b.index) }); })
      .catch(() => { if (!cancelled) setLoaded({ season, error: true }); });
    return () => { cancelled = true; };
  }, [season, wantEvents]);

  const standings = useMemo(() => seasonStandings(swings, season), [swings, season]);
  const champ = records.find(r => r.season === season)?.champion;
  const events = loaded?.season === season ? loaded : null;

  return (
    <div>
      <select value={season ?? ''} onChange={e => setSeason(Number(e.target.value))} aria-label="Season"
        style={{ ...theme.select, width: 'auto', fontSize: fontSize.lg, marginBottom: 10 }}>
        {years.map(y => <option key={y} value={y}>{y}</option>)}
      </select>

      <div style={{ marginBottom: 10 }}>
        <Pills items={SEASON_TABS} value={wantEvents ? sub : 'results'} onChange={setSub} small />
      </div>
      {/* Draft, rosters and moves exist from 2015; 2013-14 are swing totals only. */}
      {wantEvents && sub === 'draft' && <DraftTab season={season} onOpenPlayer={onOpenPlayer} />}
      {wantEvents && sub === 'rosters' && <RostersTab season={season} onOpenPlayer={onOpenPlayer} />}
      {wantEvents && sub === 'moves' && <MovesTab season={season} onOpenPlayer={onOpenPlayer} />}

      {(sub === 'results' || !wantEvents) && standings.map(w => (
        <Row key={w.managerId} gold={w.managerId === champ?.managerId}>
          <span style={{ ...cell, width: 18, color: colors.textGold, fontWeight: 700 }}>{w.place}</span>
          <span style={{ flex: 1, minWidth: 0 }}>
            <span style={{ ...cell, color: colors.textPrimary }}><TeamName name={w.teamLabel} /></span>
            <span style={{ ...muted, display: 'block' }}>
              W {money(w.west)} · Sp {money(w.spring)} · Su {money(w.summer)} · F {money(w.fall)}
            </span>
          </span>
          <span style={{ ...cell, color: colors.earningsGreen }}>{money(w.total)}</span>
        </Row>
      ))}

      {wantEvents && sub === 'results' && (
        <div style={{ marginTop: 14 }}>
          <div style={{ ...theme.sectionTitle, color: colors.textGold, marginBottom: 6 }}>Events</div>
          {!events && <div style={theme.emptyState}>Loading {season}…</div>}
          {events?.error && <div style={theme.emptyState}>Could not load the {season} events.</div>}
          {events?.events?.map(ev => {
            const win = eventWinner(ev);
            return (
              <Row key={ev.id}>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ ...cell, color: colors.textPrimary }}>{ev.espn?.name ?? ev.tab}</span>
                  {ev.major && <span style={{ ...muted, color: colors.textGold, marginLeft: 5 }}>MAJOR</span>}
                  {ev.flags?.includes('hand-sourced-results') && <span style={{ ...muted, marginLeft: 5 }}>hand-sourced</span>}
                </span>
                {win ? (
                  <span style={{ textAlign: 'right' }}>
                    <span style={{ ...cell, color: colors.earningsGreen }}>{money(win.total)}</span>
                    <span style={{ ...muted, display: 'block' }}>{win.manager}</span>
                  </span>
                ) : <span style={muted}>no lineups</span>}
              </Row>
            );
          })}
        </div>
      )}
    </div>
  );
};

export const StatsView = () => {
  const [tab, setTab] = useState('champions');
  const [data, setData] = useState(null); // { records, swings } | { error }
  const [managerId, setManagerId] = useState(null);
  const [playerId, setPlayerId] = useState(null);

  // A golfer link anywhere (favourites, draft, rosters, moves) lands in the explorer.
  const openPlayer = (id) => { setPlayerId(id); setTab('players'); window.scrollTo?.(0, 0); };

  useEffect(() => {
    let cancelled = false;
    Promise.all([historyApi.records(), historyApi.swings()])
      .then(([records, swings]) => { if (!cancelled) setData({ records, swings }); })
      .catch(() => { if (!cancelled) setData({ error: true }); });
    return () => { cancelled = true; };
  }, []);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 720, margin: '0 auto', width: '100%' }}>
      <span style={{ ...theme.sectionTitle, color: colors.textGold }}>League history</span>

      <Pills items={TABS} value={tab} onChange={(id) => { setTab(id); setManagerId(null); }} />

      {!data && <div style={theme.emptyState}>Loading the record book…</div>}
      {data?.error && (
        <div style={theme.emptyState}>
          Could not read the league history. It is loaded by scripts/import-history.mjs, and
          the history_* read rules must be published.
        </div>
      )}
      {data?.records && (
        <>
          {tab === 'champions' && <ChampionsTab records={data.records} />}
          {tab === 'managers' && !managerId && <ManagersTab records={data.records} swings={data.swings} onOpen={setManagerId} />}
          {tab === 'managers' && managerId && (
            <ManagerDetail managerId={managerId} records={data.records} swings={data.swings}
              onBack={() => setManagerId(null)} onOpenPlayer={openPlayer} />
          )}
          {tab === 'players' && <PlayerExplorer selectedId={playerId} onSelect={setPlayerId} />}
          {tab === 'seasons' && <SeasonsTab records={data.records} swings={data.swings} onOpenPlayer={openPlayer} />}
          <div style={{ ...muted, textAlign: 'center' }}>
            Champions, finishes and swing totals are the league&apos;s published record book (2011–2026).
            Event results are from the season workbooks, rebuilt from ESPN where they were lost.
          </div>
        </>
      )}
    </div>
  );
};

export default StatsView;
