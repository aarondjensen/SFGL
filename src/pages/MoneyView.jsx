// src/pages/MoneyView.jsx
// ============================================================================
// The "$" section (More > Money): season buy-in, what has been won (swing
// winners, season winner), and the side-bet board that used to live in the
// "SFGL Side Action" Google Sheet.
//
// All arithmetic is api/_money.js. This file draws it and, for the commish,
// edits the two things that are not derived: who has paid, and the bets.
//
// Open to guests as well as managers (read-only), like the archive.
// ============================================================================

import { useState, useEffect, useMemo } from 'react';
import { sideBetsApi } from '../api/firebase';
import { BottomSheet } from '../components/BottomSheet';
import { useDialog } from './DialogContext';
import { moneyLedger, settleBet } from '../../api/_money.js';
import { SEASON } from '../../api/_league.js';
import { theme, colors, fonts, fontSize, white } from '../theme.js';

const fmt = (n, { sign = false } = {}) => {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  const abs = Math.abs(v);
  const body = '$' + (Number.isInteger(abs) ? abs : abs.toFixed(2));
  if (v < 0) return '-' + body;
  return (sign && v > 0 ? '+' : '') + body;
};
const netColor = (n) => (n > 0 ? colors.earningsGreen : n < 0 ? colors.danger : colors.textSecondary);

const label = {
  fontFamily: fonts.sans, fontSize: fontSize.xs, fontWeight: 700, letterSpacing: '1px',
  textTransform: 'uppercase', color: colors.textGold,
};

const SubTab = ({ active, onClick, children }) => (
  <button
    onClick={onClick}
    aria-pressed={active}
    style={{
      ...theme.btnSecondary, flex: 1, padding: '8px 10px',
      color: active ? colors.textGold : colors.textSecondary,
      background: active ? white(0.06) : 'transparent',
    }}
  >{children}</button>
);

// ── Ledger ──────────────────────────────────────────────────────────────────
const Ledger = ({ ledger, settings, isCommissioner, setSettings }) => {
  const dialog = useDialog();
  const { rows, leader, totals } = ledger;
  const sorted = [...rows].sort((a, b) => b.net - a.net);
  const buyInSet = ledger.rows[0]?.buyIn > 0;
  const leaderRow = leader && rows.find(r => r.teamId === leader.teamId);

  const togglePaid = async (row) => {
    try {
      await setSettings({
        ...settings,
        buyInPaid: { ...(settings?.buyInPaid || {}), [row.teamId]: !row.buyInPaid },
      });
    } catch (err) {
      dialog.showToast('Error: ' + err.message, 'error');
    }
  };

  const Line = ({ k, v, color }) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
      <span style={{ color: colors.textMuted }}>{k}</span>
      <span style={{ color: color || colors.textSecondary, fontFamily: fonts.mono }}>{v}</span>
    </div>
  );

  return (
    <div>
      <div style={{ ...theme.card, padding: '12px 14px', marginBottom: 10 }}>
        <div style={label}>{SEASON} season</div>
        <div style={{ display: 'flex', gap: 16, marginTop: 8, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontFamily: fonts.mono, fontSize: fontSize.xl, color: colors.textPrimary }}>
              {buyInSet ? fmt(totals.buyInCollected) : '—'}
              {buyInSet && <span style={{ fontSize: fontSize.sm, color: colors.textMuted }}> / {fmt(totals.buyIn)}</span>}
            </div>
            <div style={{ fontFamily: fonts.sans, fontSize: fontSize.xs, color: colors.textMuted }}>buy-ins collected</div>
          </div>
          <div>
            <div style={{ fontFamily: fonts.sans, fontSize: fontSize.md, color: colors.textGold }}>
              {leaderRow ? leaderRow.team.name : '—'}
            </div>
            <div style={{ fontFamily: fonts.sans, fontSize: fontSize.xs, color: colors.textMuted }}>
              {leader?.final ? 'season winner' : 'season leader (not final)'}
              {settings?.seasonPrize > 0 && ` · ${fmt(settings.seasonPrize)}`}
            </div>
          </div>
        </div>
        {!buyInSet && (
          <div style={{ marginTop: 8, fontFamily: fonts.sans, fontSize: fontSize.sm, color: colors.textMuted }}>
            {isCommissioner
              ? 'Set the buy-in and season prize in Commish › Season Settings.'
              : 'Buy-in not set yet.'}
          </div>
        )}
      </div>

      {sorted.map(r => (
        <div key={r.teamId} style={{ ...theme.card, padding: '10px 14px', marginBottom: 6 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span style={{ flex: 1, minWidth: 0, fontFamily: fonts.sans, fontSize: fontSize.md, color: colors.textPrimary }}>
              {r.team.name}
            </span>
            <span style={{ fontFamily: fonts.mono, fontSize: fontSize.lg, color: netColor(r.net) }}>
              {fmt(r.net, { sign: true })}
            </span>
          </div>
          <div style={{ marginTop: 6, fontFamily: fonts.sans, fontSize: fontSize.sm, display: 'grid', gap: 2 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
              <span style={{ color: colors.textMuted }}>
                Buy-in {buyInSet ? (r.buyInPaid ? '· paid' : '· owed') : ''}
              </span>
              <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                {isCommissioner && buyInSet && (
                  <button
                    onClick={() => togglePaid(r)}
                    style={{ ...theme.btnSecondary, padding: '2px 8px', fontSize: fontSize.xs, letterSpacing: '0.5px' }}
                  >{r.buyInPaid ? 'Mark unpaid' : 'Mark paid'}</button>
                )}
                <span style={{ color: r.buyInPaid || !buyInSet ? colors.textSecondary : colors.warning, fontFamily: fonts.mono }}>
                  {buyInSet ? fmt(-r.buyIn) : '—'}
                </span>
              </span>
            </div>
            {r.fees > 0 && <Line k="Waiver / FA fees" v={fmt(-r.fees)} />}
            {r.swingWins.map(w => (
              <Line key={w.segment} k={`${w.segment} winner`} v={fmt(w.amount, { sign: true })} color={colors.earningsGreen} />
            ))}
            {r.seasonPrize > 0 && (
              <Line
                k={r.seasonPrizeProjected ? 'Season winner (projected)' : 'Season winner'}
                v={fmt(r.seasonPrize, { sign: true })}
                color={r.seasonPrizeProjected ? colors.textMuted : colors.earningsGreen}
              />
            )}
            {(r.bets !== 0 || r.atRisk > 0) && (
              <Line
                k={r.atRisk > 0 ? `Side bets (${fmt(r.atRisk)} open)` : 'Side bets'}
                v={fmt(r.bets, { sign: true })}
                color={netColor(r.bets)}
              />
            )}
          </div>
        </div>
      ))}
    </div>
  );
};

// ── Bets ────────────────────────────────────────────────────────────────────
const sideText = (side, nameOf) =>
  (side || []).map(p => `${nameOf(p.teamId)} ${fmt(p.stake)}`).join(', ') || '—';

const BetRow = ({ bet, nameOf, isCommissioner, loggedInTeamId, onSettle, onDelete }) => {
  const open = !bet.result || bet.result === 'pending';
  // A proposer may withdraw their own bet while it is open (firestore.rules agrees).
  const canDelete = isCommissioner || (open && !!loggedInTeamId && bet.createdBy === loggedInTeamId);
  const net = settleBet(bet);
  return (
    <div style={{ ...theme.card, padding: '10px 14px', marginBottom: 6 }}>
      <div style={{ fontFamily: fonts.sans, fontSize: fontSize.md, color: colors.textPrimary }}>{bet.title}</div>
      <div style={{ marginTop: 4, fontFamily: fonts.sans, fontSize: fontSize.sm, color: colors.textSecondary }}>
        <span style={{ color: bet.result === 'for' ? colors.earningsGreen : undefined }}>For: {sideText(bet.for, nameOf)}</span>
        <br />
        <span style={{ color: bet.result === 'against' ? colors.earningsGreen : undefined }}>Against: {sideText(bet.against, nameOf)}</span>
      </div>
      {!open && (
        <div style={{ marginTop: 4, fontFamily: fonts.mono, fontSize: fontSize.sm, color: colors.textMuted }}>
          {bet.result === 'push'
            ? 'Push — no money moves'
            : Object.entries(net).map(([id, n]) => `${nameOf(id)} ${fmt(n, { sign: true })}`).join(' · ')}
        </div>
      )}
      {(isCommissioner || canDelete) && (
        <div style={{ marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {isCommissioner && ['for', 'against', 'push'].map(r => (
            <button
              key={r}
              onClick={() => onSettle(bet, bet.result === r ? 'pending' : r)}
              aria-pressed={bet.result === r}
              style={{
                ...theme.btnSecondary, padding: '3px 10px', fontSize: fontSize.xs, letterSpacing: '0.5px',
                color: bet.result === r ? colors.textGold : colors.textSecondary,
              }}
            >{r === 'push' ? 'Push' : r === 'for' ? 'For won' : 'Against won'}</button>
          ))}
          {canDelete && <button
            onClick={() => onDelete(bet)}
            style={{ ...theme.btnSecondary, padding: '3px 10px', fontSize: fontSize.xs, letterSpacing: '0.5px', color: colors.danger, marginLeft: 'auto' }}
          >{isCommissioner ? 'Delete' : 'Withdraw'}</button>}
        </div>
      )}
    </div>
  );
};

const AddBetSheet = ({ teams, onClose, onSave, loggedInTeamId, isCommissioner }) => {
  const [title, setTitle] = useState('');
  const [stake, setStake] = useState(10);
  // teamId -> { side: 'for'|'against', stake: string } ; absent = not in the bet
  // A manager's own team starts on the For side; the commish starts blank.
  const [entries, setEntries] = useState(() => (!isCommissioner && loggedInTeamId ? { [loggedInTeamId]: { side: 'for', stake: '' } } : {}));
  const [saving, setSaving] = useState(false);

  const setSide = (id, side) => setEntries(prev => {
    const next = { ...prev };
    if (!side) delete next[id]; else next[id] = { stake: '', ...prev[id], side };
    return next;
  });
  const setEntryStake = (id, v) => setEntries(prev => ({ ...prev, [id]: { ...prev[id], stake: v } }));

  const build = (side) => Object.entries(entries)
    .filter(([, e]) => e.side === side)
    .map(([teamId, e]) => ({ teamId, stake: Number(e.stake) || Number(stake) || 0 }));
  const forSide = build('for');
  const againstSide = build('against');
  // Managers may only propose bets they are in, so nobody can stake a third party.
  const inBet = isCommissioner || !!entries[loggedInTeamId];
  const valid = title.trim() && inBet && forSide.length && againstSide.length
    && [...forSide, ...againstSide].every(p => p.stake > 0);

  const save = async () => {
    setSaving(true);
    try {
      await onSave({ season: SEASON, title: title.trim(), result: 'pending', for: forSide, against: againstSide, createdBy: loggedInTeamId || null });
      onClose();
    } finally { setSaving(false); }
  };

  return (
    <BottomSheet isOpen onClose={onClose} variant="panel" accent={colors.textGold} label="Add bet">
      <div style={{ padding: 16, display: 'grid', gap: 10 }}>
        <div style={label}>New bet</div>
        <input
          style={theme.input} placeholder="e.g. Scheffler over Rory, season earnings"
          value={title} onChange={e => setTitle(e.target.value)} aria-label="Bet description"
        />
        <label style={{ fontFamily: fonts.sans, fontSize: fontSize.sm, color: colors.textMuted }}>
          Default stake per person
          <input
            type="number" min={0} style={{ ...theme.input, marginTop: 4 }}
            value={stake} onChange={e => setStake(e.target.value)}
          />
        </label>
        {teams.map(t => {
          const id = t.id || t.name;
          const e = entries[id];
          return (
            <div key={id} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span style={{ flex: 1, minWidth: 0, fontFamily: fonts.sans, fontSize: fontSize.base, color: colors.textPrimary }}>{t.name}</span>
              <select
                aria-label={`${t.name} side`} style={{ ...theme.select, width: 110, padding: '6px 8px' }}
                value={e?.side || ''} onChange={ev => setSide(id, ev.target.value)}
              >
                <option value="">Not in</option>
                <option value="for">For</option>
                <option value="against">Against</option>
              </select>
              {e && (
                <input
                  type="number" min={0} aria-label={`${t.name} stake`} placeholder={String(stake)}
                  style={{ ...theme.input, width: 70, padding: '6px 8px' }}
                  value={e.stake} onChange={ev => setEntryStake(id, ev.target.value)}
                />
              )}
            </div>
          );
        })}
        <div style={{ fontFamily: fonts.sans, fontSize: fontSize.xs, color: colors.textMuted }}>
          {!isCommissioner && 'Your team has to be in the bet. '}Losers each pay their stake; the winners split that pot in proportion to their stakes.
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button style={{ ...theme.btnSecondary, flex: 1 }} onClick={onClose}>Cancel</button>
          <button style={{ ...theme.btnPrimary, flex: 1, opacity: valid && !saving ? 1 : 0.5 }} disabled={!valid || saving} onClick={save}>
            {saving ? 'Saving…' : 'Add bet'}
          </button>
        </div>
      </div>
    </BottomSheet>
  );
};

const BetsTab = ({ bets, teams, isCommissioner, loggedInTeamId }) => {
  const dialog = useDialog();
  const [adding, setAdding] = useState(false);
  const nameOf = (id) => teams.find(t => (t.id || t.name) === id)?.name || id;

  const bySeason = useMemo(() => {
    const m = new Map();
    [...bets]
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .forEach(b => { const k = b.season ?? 'Other'; m.set(k, [...(m.get(k) || []), b]); });
    return [...m.entries()].sort((a, b) => String(b[0]).localeCompare(String(a[0])));
  }, [bets]);

  const guard = (fn) => async (...a) => {
    try { await fn(...a); } catch (err) { dialog.showToast('Error: ' + err.message, 'error'); }
  };
  const onSettle = guard((bet, result) => sideBetsApi.update(bet.id, { result }));
  const onDelete = guard(async (bet) => {
    const ok = await dialog.showConfirm('Delete bet', `Delete "${bet.title}"? This cannot be undone.`, { type: 'danger', confirmText: 'Delete' });
    if (ok) await sideBetsApi.remove(bet.id);
  });

  return (
    <div>
      {(isCommissioner || loggedInTeamId) && (
        <button style={{ ...theme.btnPrimary, width: '100%', marginBottom: 10 }} onClick={() => setAdding(true)}>
          + Add bet
        </button>
      )}
      {bySeason.length === 0 && <div style={theme.emptyState}>No side bets yet.</div>}
      {bySeason.map(([season, list]) => (
        <div key={season} style={{ marginBottom: 14 }}>
          <div style={{ ...label, marginBottom: 6 }}>{season}</div>
          {list.map(b => (
            <BetRow key={b.id} bet={b} nameOf={nameOf} isCommissioner={isCommissioner} loggedInTeamId={loggedInTeamId} onSettle={onSettle} onDelete={onDelete} />
          ))}
        </div>
      ))}
      {adding && (
        <AddBetSheet
          teams={teams}
          loggedInTeamId={loggedInTeamId}
          isCommissioner={isCommissioner}
          onClose={() => setAdding(false)}
          onSave={guard((bet) => sideBetsApi.add(bet))}
        />
      )}
    </div>
  );
};

// ── View ────────────────────────────────────────────────────────────────────
export const MoneyView = ({ teams, tournaments, transactions, settings, setSettings, isCommissioner, loggedInTeamId }) => {
  const [tab, setTab] = useState('ledger');
  const [bets, setBets] = useState([]);

  useEffect(() => sideBetsApi.subscribe(setBets), []);

  // The ledger counts this season's bets only; the Bets tab shows every season.
  const ledger = useMemo(() => moneyLedger({
    teams, tournaments, transactions, settings,
    bets: bets.filter(b => b.season === SEASON),
  }), [teams, tournaments, transactions, settings, bets]);

  return (
    <div style={{ padding: '14px 12px' }}>
      <div style={{ display: 'flex', gap: 8, marginBottom: 12 }} role="group" aria-label="Money sections">
        <SubTab active={tab === 'ledger'} onClick={() => setTab('ledger')}>Season $</SubTab>
        <SubTab active={tab === 'bets'} onClick={() => setTab('bets')}>Side bets</SubTab>
      </div>
      {tab === 'ledger'
        ? <Ledger ledger={ledger} settings={settings} isCommissioner={isCommissioner} setSettings={setSettings} />
        : <BetsTab bets={bets} teams={teams} isCommissioner={isCommissioner} loggedInTeamId={loggedInTeamId} />}
    </div>
  );
};

export default MoneyView;
