// src/pages/admin/SeasonRolloverPanel.jsx
// ============================================================================
// Rolling the league into the next season, as an ordered checklist.
//
//   1  Archive          snapshot the closing season before anything is reset
//   2  Years of service verify the star counts BEFORE they advance
//   3  Begin NEXT       every limited player gains a year of service at once,
//                       the keeper-declaration and draft dates are set, and
//                       tagging opens to managers
//   4  Keepers          watch tagging come in; FINALIZE keepers, which locks
//                       them and releases every non-kept player to the pool
//   5  Draft order      final standings, reversed; settle a tie by hand
//   6  Open the room    usually a day or two after finalizing, so managers
//                       have time to build their boards from the released pool
//   7  Finish           keepers + picks become the new rosters
//
// Status lifecycle (api/_draft.js DRAFT_STATUS):
//   setup -> keepers -> finalized -> drafting -> complete
//
// Two steps are irreversible in ways that matter. Step 3 advances years of
// service, which is not idempotent, so a marker (`yearsAdvancedAt`) is written
// and checked — a second click must never add a second year. Step 4's finalize
// rewrites every roster AND deletes every transaction: buildEffectiveRoster
// replays processed transactions on top of `team.roster`, so last season's
// add/drops left in place would replay over the new rosters and hand back
// players who were never kept. The archive is the only copy of the season after
// that, so both buttons refuse to run without one.
//
// What this panel deliberately does NOT do:
//
//   • bump SEASON. It is a build-time constant (vite.config.ts substitutes it
//     into index.html) and it keys tournament_results ids, the results-fetch
//     URL and the page title to the season still being finished. The rollover
//     runs in the gap BEFORE that bump on purpose — see NEXT_SEASON in
//     api/_league.js. The checklist at the bottom says so on screen.
//   • import the new schedule. Import Schedule already does that, and doing it
//     twice from two places is how the two would drift.
// ============================================================================

import React, { useMemo, useState, Suspense } from 'react';
import { useDialog } from '../DialogContext';
import { M, S, disabledBtn } from './adminStyles';
import { colors, fonts, fontSize, green, steel, white } from '../../theme.js';
import { SEASON, NEXT_SEASON, etWallToIso, isoToEtWall, formatETDateTime } from '../../../api/_league.js';
import { NameSet } from '../../../api/_playerNames.js';
import {
  DRAFT_STATUS, KEEPER_SLOTS, DEFAULT_LIMITED_ROUNDS,
  seasonStandings, draftOrderTeamIds, defaultDraftRounds,
  resolveDraftOrder, currentPick, pickLabel,
  rolloverRoster, rolloverTeam, rolloverRegistryOverrides, releasedRegistryOverrides,
  advanceLeagueYears, draftedRoster, completedTeam,
} from '../../../api/_draft.js';
import { DEFAULT_MULLIGANS } from '../../constants';
import { draftApi, seasonArchiveApi } from '../../api/firebase';
import { useDraft } from '../../hooks/useDraft';
import { KeeperYearsStep } from './KeeperYearsStep';
import { hydratedRoster, buildPlayerAttributeIndex, getPlayerRegistry } from '../../utils/sharedHelpers';

// Both sheets are imported dynamically HERE as well as from OffseasonBar. That
// is deliberate: a static import in one place and a dynamic one in the other
// makes rollup emit "dynamically imported but also statically imported", which
// this repo treats as a build failure — two of its bundle regressions announced
// themselves as exactly that warning.
const LazyKeeperTagModal = React.lazy(() => import('../KeeperTagModal').then(m => ({ default: m.KeeperTagModal })));
const LazyDraftModal     = React.lazy(() => import('../DraftModal').then(m => ({ default: m.DraftModal })));

const StepHeader = ({ n, title, done }) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
    <span style={{
      width: 20, height: 20, borderRadius: '50%', flexShrink: 0,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: done ? green(0.9) : white(0.08),
      border: `1px solid ${done ? green(0.9) : white(0.18)}`,
      color: done ? '#fff' : colors.textMuted,
      fontFamily: fonts.sans, fontSize: fontSize.xs, fontWeight: 800, lineHeight: 1,
    }}>
      {done ? '✓' : n}
    </span>
    <span style={M.eyebrow}>{title}</span>
  </div>
);

export const SeasonRolloverPanel = ({
  teams = [], tournaments = [], transactions = [], allPlayers = [], settings = {},
  updateTeams, setTransactions,
}) => {
  const dialog = useDialog();
  const draft = useDraft(NEXT_SEASON);
  const [busy, setBusy] = useState(null);       // which step is running
  // undefined = "ask the draft state"; true once this session has archived.
  const [archivedHere, setArchivedHere] = useState(undefined);
  const [tagging, setTagging] = useState(null); // team being tagged by the commish
  const [showDraft, setShowDraft] = useState(false);
  // Commissioner-entered ET wall-clock strings ('YYYY-MM-DDTHH:mm'). null means
  // "show what is stored". Stored as ISO instants via etWallToIso, so the
  // reminder cron and every client agree on the moment regardless of timezone.
  const [keeperWall, setKeeperWall] = useState(null);
  const [draftWall, setDraftWall] = useState(null);

  // Draft config, seeded from the stored state and editable until the draft
  // starts. Changing either re-derives the whole board — nothing about the
  // board is stored, so there is no stale snapshot to migrate.
  const [rounds, setRounds] = useState(null);
  const [limitedRounds, setLimitedRounds] = useState(null);
  const [pickSeconds, setPickSeconds] = useState(null);

  const rosterLimit = settings?.rosterLimit ?? 13;
  const suggestedRounds = defaultDraftRounds({ rosterLimit });
  const effRounds = rounds ?? draft.state?.rounds ?? suggestedRounds;
  const effLimitedRounds = limitedRounds ?? draft.state?.limitedRounds ?? DEFAULT_LIMITED_ROUNDS;
  // 0 = no pick clock. Display only; nothing is forced when it runs out.
  const effPickSeconds = pickSeconds ?? draft.state?.pickSeconds ?? 0;

  const standings = useMemo(
    () => seasonStandings({ teams, tournaments }),
    [teams, tournaments],
  );

  // The order the commissioner is editing: whatever is stored, else the
  // reversed standings. Stored wins so a hand-settled tie survives a re-render.
  const [orderDraft, setOrderDraft] = useState(null);
  const effOrder = orderDraft || draft.state?.orderTeamIds || draftOrderTeamIds(standings);

  const attrIndex = useMemo(
    () => buildPlayerAttributeIndex(teams, tournaments, getPlayerRegistry()),
    [teams, tournaments],
  );

  const rosters = useMemo(() => {
    const map = {};
    teams.forEach(t => {
      map[t.id || t.name] = hydratedRoster(t, transactions, { tournaments, attrIndex });
    });
    return map;
  }, [teams, transactions, tournaments, attrIndex]);

  const keptNames = useMemo(
    () => teams.flatMap(t => KEEPER_SLOTS.map(s => t?.keepers?.[s]).filter(Boolean)),
    [teams],
  );

  // The board comes from the SAVED state, never from the unsaved inputs above.
  // A commissioner typing 20 into the rounds box would otherwise be looking at
  // a board that has slots nobody else's client has — and a pick made against
  // one of them lands on an overall number the real board does not contain.
  // The inputs are a form; the board is the league's.
  const board = useMemo(() => (draft.state ? resolveDraftOrder(draft.state) : []), [draft.state]);
  const savedLimitedRounds = draft.state?.limitedRounds ?? DEFAULT_LIMITED_ROUNDS;
  const onTheClock = useMemo(() => currentPick(board, draft.picks), [board, draft.picks]);
  const picksMade = draft.picks.length;
  const teamName = (id) => teams.find(t => (t.id || t.name) === id)?.name || id;

  const status = draft.state?.status || null;
  const advanced = !!draft.state?.yearsAdvancedAt;
  // `finalized` means keepers are locked and the pool is released — true from
  // then on, including while drafting and after the draft. A restart returns
  // to FINALIZED, never to a state that re-prompts keeper declaration.
  const began = status === DRAFT_STATUS.KEEPERS || status === DRAFT_STATUS.FINALIZED
    || status === DRAFT_STATUS.DRAFTING || status === DRAFT_STATUS.COMPLETE;
  const finalized = status === DRAFT_STATUS.FINALIZED || status === DRAFT_STATUS.DRAFTING
    || status === DRAFT_STATUS.COMPLETE;
  const draftLocked = status === DRAFT_STATUS.DRAFTING || status === DRAFT_STATUS.COMPLETE;
  const taggedCount = teams.filter(t => KEEPER_SLOTS.some(s => t?.keepers?.[s])).length;
  const effKeeperWall = keeperWall ?? isoToEtWall(draft.state?.keeperDeadline) ?? '';
  const effDraftWall = draftWall ?? isoToEtWall(draft.state?.draftDate) ?? '';
  const archived = archivedHere !== undefined ? archivedHere : !!draft.state?.archivedAt;

  const run = async (step, fn) => {
    setBusy(step);
    try { await fn(); }
    catch (err) { dialog.showToast('Error: ' + err.message, 'error'); }
    finally { setBusy(null); }
  };

  // ── 1 · Archive ───────────────────────────────────────────────────────────
  const handleArchive = () => run('archive', async () => {
    // seasonArchiveApi splits this across documents and writes the manifest
    // last, so a part-way failure leaves nothing the archive view will offer
    // to open. Teams are archived with the rosters they ACTUALLY finished on —
    // the replayed effective rosters, not the stored arrays, which drift from
    // each other as soon as a transaction lands.
    const { archivedAt } = await seasonArchiveApi.save(SEASON, {
      standings,
      teams: teams.map(t => ({ ...t, roster: rosters[t.id || t.name] || t.roster || [] })),
      tournaments,
      transactions,
    });
    await draftApi.set(NEXT_SEASON, {
      priorSeason: SEASON,
      archivedAt,
      status: draft.state?.status || DRAFT_STATUS.SETUP,
    });
    setArchivedHere(true);
    dialog.showToast(`✓ ${SEASON} archived and readable in Season Archive`, 'success');
  });

  // ── 3 · Begin the new season ──────────────────────────────────────────────
  //
  // Advancing years of service is NOT idempotent, so it is guarded twice: the
  // button is disabled once `yearsAdvancedAt` exists, and `advancingAt` is
  // written BEFORE any team changes. If the write is interrupted the marker is
  // there but `yearsAdvancedAt` is not; the next click then skips the advance
  // (it cannot know how many teams landed) and says so, leaving the commissioner
  // to correct any stragglers in step 2's audit.
  //
  // The teams change is a function of the freshest teams, for the same reason
  // as the keeper Tag below.
  const datesPatch = () => {
    const keeperIso = effKeeperWall ? etWallToIso(effKeeperWall) : null;
    const draftIso = effDraftWall ? etWallToIso(effDraftWall) : null;
    if (effKeeperWall && !keeperIso) throw new Error('The keeper declaration date is not a valid date and time.');
    if (effDraftWall && !draftIso) throw new Error('The draft date is not a valid date and time.');
    if (keeperIso && draftIso && keeperIso > draftIso) {
      throw new Error('Keeper declaration closes after the draft starts — check the dates.');
    }
    return { keeperDeadline: keeperIso, draftDate: draftIso };
  };

  const handleSaveDates = () => run('dates', async () => {
    await draftApi.set(NEXT_SEASON, datesPatch());
    setKeeperWall(null);
    setDraftWall(null);
    dialog.showToast('✓ Dates saved — managers are reminded 24 hours before each', 'success');
  });

  const handleBegin = () => run('begin', async () => {
    if (!archived) throw new Error(`Archive ${SEASON} first.`);
    if (status && status !== DRAFT_STATUS.SETUP) throw new Error('The new season has already begun.');
    const dates = datesPatch();
    const interrupted = !!draft.state?.advancingAt && !advanced;
    const preview = advanceLeagueYears({ teams, rosters });
    const agedOut = preview.report.filter(r => r.agedOut).length;
    const ok = await dialog.showConfirm(
      `Begin the ${NEXT_SEASON} season?`,
      interrupted
        ? 'A previous attempt was interrupted part-way, so years of service will NOT be advanced again. ' +
          'Check the counts in step 2 afterwards. Keeper tagging opens to managers.'
        : `Every limited player gains a year of service now (${preview.report.length} players` +
          `${agedOut ? `, ${agedOut} of whom age out and cannot be kept` : ''}). ` +
          'This cannot be repeated. Keeper tagging opens to managers.',
      { type: 'danger', confirmText: `Begin ${NEXT_SEASON}` },
    );
    if (!ok) return;

    if (!advanced && !interrupted) {
      await draftApi.set(NEXT_SEASON, { advancingAt: new Date().toISOString() });
      await updateTeams(
        prev => advanceLeagueYears({ teams: prev, rosters }).teams,
        preview.overrides,
      );
      await draftApi.set(NEXT_SEASON, { yearsAdvancedAt: new Date().toISOString() });
    }
    await draftApi.set(NEXT_SEASON, {
      ...dates,
      status: DRAFT_STATUS.KEEPERS,
      [`${DRAFT_STATUS.KEEPERS}At`]: new Date().toISOString(),
    });
    setKeeperWall(null);
    setDraftWall(null);
    dialog.showToast(`✓ ${NEXT_SEASON} has begun — keeper tagging is open`, 'success');
  });

  // ── 4 · Finalize keepers ──────────────────────────────────────────────────
  //
  // Built in full BEFORE anything is written. rolloverRoster throws on an
  // illegal keeper, and a half-applied league — three teams on next season's
  // rosters and two still on last season's — is not a state anything in the app
  // knows how to read. Either every team is finalized or none is.
  //
  // Rosters become the keepers only; everyone else is released to the pool and
  // wiped in the registry (it never downgrades `limited` by itself, so a
  // released yellow would be handed his colour back by the first free-agent
  // add). The draft is safe either way — the round decides a drafted player's
  // colour. Transactions are deleted because they would otherwise replay onto
  // the new rosters.
  const handleFinalize = () => run('finalize', async () => {
    if (!archived) throw new Error(`Archive ${SEASON} first — this deletes every transaction.`);
    if (status !== DRAFT_STATUS.KEEPERS) throw new Error('Keepers can only be finalized while tagging is open.');

    const nextTeams = [];
    const builtRosters = [];
    for (const team of teams) {
      const id = team.id || team.name;
      const roster = rolloverRoster({
        team: { ...team, roster: rosters[id] || team.roster || [] },
        keepers: team.keepers || {},
        picks: [],
        registry: attrIndex,
        limitedRounds: savedLimitedRounds,
      });
      builtRosters.push(roster);
      nextTeams.push(rolloverTeam({ team, roster, mulligans: DEFAULT_MULLIGANS, keepKeepers: true }));
    }
    const missing = teams.filter(t => !KEEPER_SLOTS.some(s => t?.keepers?.[s])).map(t => t.name);

    const ok = await dialog.showConfirm(
      'Finalize keepers and release the pool?',
      `${missing.length ? `${missing.join(', ')} ${missing.length === 1 ? 'has' : 'have'} not tagged anyone. ` : ''}` +
      `Every roster becomes its keepers, everyone else goes into the draft pool, and all ` +
      `${transactions.length} ${SEASON} transactions are deleted. Managers can browse the pool and ` +
      `build their boards, but the draft room stays closed until you open it. Keepers lock.`,
      { type: 'danger', confirmText: 'Finalize keepers' },
    );
    if (!ok) return;

    const keptNow = new NameSet(builtRosters.flat().map(p => p?.name).filter(Boolean));
    const released = Object.keys(attrIndex).filter(name => name && !keptNow.has(name));

    // registryOverrides force-set the start counts to zero — the durable
    // registry merges tallies with Math.max, so without it every limited player
    // would arrive carrying last season's starts against a reset cap. Kept
    // players go last so a name in both lists ends up with the roster's value.
    await updateTeams(nextTeams, {
      ...releasedRegistryOverrides(released),
      ...rolloverRegistryOverrides(builtRosters),
    });
    // Explicit deletion: sync() is upsert-only and never infers a delete.
    if (transactions.length) await setTransactions([], { deleted: transactions });

    await draftApi.set(NEXT_SEASON, {
      status: DRAFT_STATUS.FINALIZED,
      finalizedAt: new Date().toISOString(),
    });
    dialog.showToast('✓ Keepers finalized — the pool is released', 'success');
  });

  // ── 5 · Order ─────────────────────────────────────────────────────────────
  const move = (index, delta) => {
    const next = [...effOrder];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setOrderDraft(next);
  };

  const handleSaveOrder = () => run('order', async () => {
    await draftApi.set(NEXT_SEASON, {
      orderTeamIds: effOrder,
      rounds: effRounds,
      limitedRounds: effLimitedRounds,
      pickSeconds: Math.max(0, Math.min(600, Math.trunc(Number(effPickSeconds) || 0))),
    });
    setPickSeconds(null);
    setOrderDraft(null);
    setRounds(null);
    setLimitedRounds(null);
    dialog.showToast('✓ Draft order saved', 'success');
  });

  // ── 6 · Open the room ─────────────────────────────────────────────────────
  const handleOpenRoom = () => run('status', async () => {
    if (status !== DRAFT_STATUS.FINALIZED) throw new Error('Finalize keepers before opening the draft room.');
    await draftApi.set(NEXT_SEASON, {
      status: DRAFT_STATUS.DRAFTING,
      [`${DRAFT_STATUS.DRAFTING}At`]: new Date().toISOString(),
    });
    dialog.showToast('✓ The draft room is open', 'success');
  });

  // ── 6b · Restart ──────────────────────────────────────────────────────────
  //
  // The way out when a draft goes wrong in a way undoing single picks cannot
  // fix — a wrong order discovered at pick 20, a pool problem, a bug.
  //
  // The status leaves `drafting` FIRST. firestore.rules lets a manager create a
  // pick only while the status is `drafting`, so flipping it is what stops
  // anyone landing a pick mid-wipe; clearing the picks first would leave the
  // draft open while its board is being deleted underneath it. It also unlocks
  // the order step so the order and round counts can be corrected.
  //
  // It goes back to `finalized`, NOT `keepers` and not `setup`. Keepers are
  // independent of the draft: reopening tagging would put the banner back in
  // front of every manager and ask them to declare keepers they have already
  // declared, and the released pool must stay released. `finalized` is the
  // state managers already know — the pool is open for browsing, the room is
  // closed.
  //
  // Order, rounds, trades and keeper tags are all KEPT — they are inputs to the
  // draft, not results of it. Only the picks are results. If the wipe fails
  // part-way the status is already back and the leftover picks keep this
  // button visible, so retrying is the same click.
  const handleRestart = () => run('restart', async () => {
    if (status === DRAFT_STATUS.COMPLETE) {
      throw new Error('The rollover has already been applied — rosters are rewritten. Restore from the archive instead.');
    }
    const ok = await dialog.showConfirm(
      'Restart the draft?',
      `All ${picksMade} pick${picksMade === 1 ? '' : 's'} made so far are deleted and the room is closed. ` +
      'Keepers stay locked and the pool stays released. ' +
      'The draft order, round counts and pick trades are kept, and you can edit the order again ' +
      'before reopening the room.',
      { type: 'danger', confirmText: 'Restart draft' },
    );
    if (!ok) return;
    await draftApi.set(NEXT_SEASON, {
      status: DRAFT_STATUS.FINALIZED,
      restartedAt: new Date().toISOString(),
    });
    const cleared = await draftApi.clearPicks(NEXT_SEASON);
    dialog.showToast(`✓ Draft restarted — ${cleared} pick${cleared === 1 ? '' : 's'} cleared`, 'success');
  });

  // ── 7 · Finish ────────────────────────────────────────────────────────────
  //
  // Rosters are already the keepers (step 4); this adds the picks. Built in
  // full before anything is written, for the same all-or-nothing reason.
  const handleApply = () => run('apply', async () => {
    if (status !== DRAFT_STATUS.DRAFTING) throw new Error('The draft room must be open to finish the draft.');
    const nextTeams = [];
    const builtRosters = [];
    for (const team of teams) {
      const id = team.id || team.name;
      const roster = draftedRoster({
        team: { ...team, roster: rosters[id] || team.roster || [] },
        picks: board.filter(p => p.teamId === id).map(p => ({
          ...p,
          player: draft.picks.find(x => Number(x.overall) === Number(p.overall))?.player,
        })).filter(p => p.player),
        registry: attrIndex,
        limitedRounds: savedLimitedRounds,
      });
      builtRosters.push(roster);
      nextTeams.push(completedTeam({ team, roster }));
    }
    const ok = await dialog.showConfirm(
      `Finish the ${NEXT_SEASON} draft?`,
      `Every roster becomes its keepers plus its ${picksMade} draft pick${picksMade === 1 ? '' : 's'}. ` +
      'Keeper tags are cleared. Undrafted players stay in the pool.',
      { type: 'danger', confirmText: 'Finish draft' },
    );
    if (!ok) return;
    await updateTeams(nextTeams, rolloverRegistryOverrides(builtRosters));
    await draftApi.set(NEXT_SEASON, {
      status: DRAFT_STATUS.COMPLETE,
      completedAt: new Date().toISOString(),
    });
    dialog.showToast(`✓ ${NEXT_SEASON} rosters are live`, 'success');
  });

  const tagTeam = tagging ? teams.find(t => (t.id || t.name) === tagging) : null;

  return (
    <div style={M.page}>
      {/* ── Where we are ── */}
      <div style={M.group}>
        <div style={M.eyebrow}>{SEASON} → {NEXT_SEASON}</div>
        <div style={M.descText}>
          {status === DRAFT_STATUS.COMPLETE
            ? `${NEXT_SEASON} rosters are live. Finish the checklist at the bottom.`
            : status === DRAFT_STATUS.DRAFTING
              ? `Draft running — ${picksMade} of ${board.length} picks in.`
              : status === DRAFT_STATUS.FINALIZED
                ? `Keepers are final and the pool is released. The draft room is closed${draft.state?.draftDate ? ` until ${formatETDateTime(draft.state.draftDate)}` : ''}.`
                : status === DRAFT_STATUS.KEEPERS
                  ? `Keeper tagging is open — ${taggedCount} of ${teams.length} teams have tagged.`
                  : advanced
                    ? 'Years of service have advanced.'
                    : 'Nothing has been started yet.'}
        </div>
        <div style={M.statusRow}>
          <span style={M.statusDot(archived ? colors.earningsGreen : colors.textMuted)} />
          <span style={{ fontFamily: fonts.sans, fontSize: fontSize.sm, color: colors.textSecondary }}>
            {archived ? `${SEASON} archived` : `${SEASON} not archived`}
          </span>
        </div>
      </div>

      {/* ── 1 · Archive ── */}
      <div style={M.group}>
        <StepHeader n={1} title="Archive the season" done={archived} />
        <div style={M.descText}>
          Writes the final standings, the rosters teams finished on, the schedule with
          its results and every transaction. Managers can read it afterwards under
          More → Season Archive, which is the only way back to {SEASON} once step 4 has
          deleted the transactions and the schedule import has replaced the events.
          Beginning the new season and finalizing keepers will not run without it.
        </div>
        <button
          onClick={handleArchive}
          disabled={busy === 'archive'}
          className="modal-feel-lift modal-feel-primary"
          style={{ ...M.btnPrimary, ...disabledBtn(busy === 'archive') }}
        >
          {busy === 'archive' ? '⏳ Archiving…' : archived ? `Re-archive ${SEASON}` : `Archive ${SEASON}`}
        </button>
      </div>

      {/* ── 2 · Years of service ── */}
      <div style={M.group}>
        <StepHeader n={2} title="Years of service" done={advanced} />
        <div style={M.descText}>
          Check the counts BEFORE step 3 adds a year to every limited player. After it,
          the same screen is the place to correct an individual count.
        </div>
        <KeeperYearsStep teams={teams} rosters={rosters} updateTeams={updateTeams} />
      </div>

      {/* ── 3 · Begin the new season ── */}
      <div style={M.group}>
        <StepHeader n={3} title={`Begin ${NEXT_SEASON}`} done={began} />
        <div style={M.descText}>
          Every limited player gains a year of service immediately, and keeper
          tagging opens to managers. A limited player who goes past three years has
          aged out — managers see him locked and cannot select him. Blue and
          unlimited players are not advanced. Set the two dates and managers get a
          notification 24 hours before each (Eastern time). The dates are
          informational: tagging stays open until you finalize.
        </div>
        <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
          <div style={{ flex: 1 }}>
            <label style={S.lbl} htmlFor="sfgl-keeper-date">Keeper declaration closes (ET)</label>
            <input
              id="sfgl-keeper-date" type="datetime-local"
              value={effKeeperWall}
              onChange={e => setKeeperWall(e.target.value)}
              disabled={finalized}
              style={{ ...M.input, width: '100%', boxSizing: 'border-box' }}
            />
          </div>
          <div style={{ flex: 1 }}>
            <label style={S.lbl} htmlFor="sfgl-draft-date">Draft starts (ET)</label>
            <input
              id="sfgl-draft-date" type="datetime-local"
              value={effDraftWall}
              onChange={e => setDraftWall(e.target.value)}
              disabled={draftLocked}
              style={{ ...M.input, width: '100%', boxSizing: 'border-box' }}
            />
          </div>
        </div>
        {!archived && !began && (
          <div style={{
            padding: '8px 11px', borderRadius: 4, marginBottom: 8,
            background: colors.warningBg, border: `1px solid ${colors.warningBorder}`,
            fontFamily: fonts.sans, fontSize: fontSize.sm, color: colors.warning,
          }}>
            Archive {SEASON} first (step 1).
          </div>
        )}
        {draft.state?.advancingAt && !advanced && (
          <div style={{
            padding: '8px 11px', borderRadius: 4, marginBottom: 8,
            background: colors.warningBg, border: `1px solid ${colors.warningBorder}`,
            fontFamily: fonts.sans, fontSize: fontSize.sm, color: colors.warning,
          }}>
            A previous attempt was interrupted part-way. Check the counts in step 2 — the
            years will not be advanced a second time.
          </div>
        )}
        <div style={{ display: 'flex', gap: 8 }}>
          {!began && (
            <button
              onClick={handleBegin}
              disabled={busy === 'begin' || !archived}
              className="modal-feel-lift"
              style={{ ...M.btnDanger, flex: 1, ...disabledBtn(busy === 'begin' || !archived) }}
            >
              {busy === 'begin' ? '⏳ Beginning…' : `Begin ${NEXT_SEASON} & open tagging`}
            </button>
          )}
          {began && (
            <button
              onClick={handleSaveDates}
              disabled={busy === 'dates'}
              className="modal-feel-lift modal-feel-primary"
              style={{ ...M.btnPrimary, flex: 1, ...disabledBtn(busy === 'dates') }}
            >
              {busy === 'dates' ? '⏳ Saving…' : 'Save dates'}
            </button>
          )}
        </div>
      </div>

      {/* ── 4 · Keepers ── */}
      <div style={M.group}>
        <StepHeader n={4} title="Keepers" done={finalized} />
        <div style={M.descText}>
          One limited keeper and one unlimited keeper per manager. Finalizing locks
          the tags and releases every non-kept player into the draft pool; do it a
          day or two before the draft room opens so managers can build their boards.
          Tag lets you set or clear a team&apos;s keepers until then.
        </div>

        {teams.map(t => {
          const id = t.id || t.name;
          const k = t.keepers || {};
          return (
            <div
              key={id}
              style={{
                display: 'flex', alignItems: 'center', gap: 8,
                padding: '7px 9px', marginBottom: 3, borderRadius: 4,
                background: white(0.025), border: `1px solid ${colors.borderSubtle}`,
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontFamily: fonts.sans, fontSize: fontSize.md, color: colors.textPrimary }}>
                  {t.name}
                </div>
                <div style={{ fontFamily: fonts.sans, fontSize: fontSize.xs, marginTop: 1 }}>
                  <span style={{ color: k.limited ? colors.textGold : colors.textMuted }}>
                    {k.limited || 'no limited keeper'}
                  </span>
                  <span style={{ color: colors.textMuted }}> · </span>
                  <span style={{ color: k.unlimited ? steel(0.9) : colors.textMuted }}>
                    {k.unlimited || 'no unlimited keeper'}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setTagging(id)}
                disabled={status !== DRAFT_STATUS.KEEPERS}
                style={{ ...M.btnSecondary, padding: '4px 10px', flexShrink: 0, ...disabledBtn(status !== DRAFT_STATUS.KEEPERS) }}
              >
                Tag
              </button>
            </div>
          );
        })}

        <button
          onClick={handleFinalize}
          disabled={busy === 'finalize' || !archived || status !== DRAFT_STATUS.KEEPERS}
          className="modal-feel-lift"
          style={{
            ...M.btnDanger, marginTop: 8,
            ...disabledBtn(busy === 'finalize' || !archived || status !== DRAFT_STATUS.KEEPERS),
          }}
        >
          {busy === 'finalize' ? '⏳ Finalizing…'
            : finalized ? 'Keepers are final'
            : `Finalize keepers (${taggedCount} of ${teams.length} tagged)`}
        </button>
        <div style={{ fontFamily: fonts.sans, fontSize: fontSize.caption, color: colors.textGoldDim, marginTop: 4 }}>
          {finalized
            ? 'Locked. Use the normal roster tools for any later change.'
            : 'Rewrites every roster to its keepers and deletes the closing season’s transactions.'}
        </div>
      </div>

      {/* ── 5 · Draft order ── */}
      <div style={M.group}>
        <StepHeader n={5} title="Draft order" done={!!draft.state?.orderTeamIds?.length} />
        <div style={M.descText}>
          Reverse final standings — last place picks first — and it snakes every round.
          Ties break on team id, so settle a real one with the arrows.
        </div>
        <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
          <div style={{ flex: 1 }}>
            <label style={S.lbl} htmlFor="sfgl-rounds">Rounds</label>
            <input
              id="sfgl-rounds"
              type="number" min="1" max="30"
              value={effRounds}
              onChange={e => setRounds(Number(e.target.value))}
              style={{ ...M.input, width: '100%', boxSizing: 'border-box' }}
            />
          </div>
          <div style={{ flex: 1 }}>
            <label style={S.lbl} htmlFor="sfgl-limited-rounds">Limited rounds</label>
            <input
              id="sfgl-limited-rounds"
              type="number" min="0" max="30"
              value={effLimitedRounds}
              onChange={e => setLimitedRounds(Number(e.target.value))}
              style={{ ...M.input, width: '100%', boxSizing: 'border-box' }}
            />
          </div>
        </div>
        <div style={{ marginBottom: 8 }}>
          <label style={S.lbl} htmlFor="sfgl-pick-seconds">Seconds per pick (0 = no clock)</label>
          <input
            id="sfgl-pick-seconds"
            type="number" min="0" max="600" step="5"
            value={effPickSeconds}
            onChange={e => setPickSeconds(Number(e.target.value))}
            style={{ ...M.input, width: '100%', boxSizing: 'border-box' }}
          />
          <div style={{ fontFamily: fonts.sans, fontSize: fontSize.caption, color: colors.textGoldDim, marginTop: 4 }}>
            Managers see a countdown on the pick. It is a guide only — nothing is picked
            automatically when it runs out.
          </div>
        </div>
        <div style={{ fontFamily: fonts.sans, fontSize: fontSize.caption, color: colors.textGoldDim, marginBottom: 8 }}>
          {suggestedRounds} rounds fills a {rosterLimit}-man roster around {KEEPER_SLOTS.length} keepers.
          The first {effLimitedRounds} round{effLimitedRounds === 1 ? '' : 's'} make their picks limited.
        </div>

        {effOrder.map((teamId, i) => {
          const row = standings.find(s => s.teamId === teamId);
          return (
            <div
              key={teamId}
              style={{
                display: 'flex', alignItems: 'center', gap: 8,
                padding: '7px 9px', marginBottom: 3, borderRadius: 4,
                background: white(0.025), border: `1px solid ${colors.borderSubtle}`,
              }}
            >
              <span style={{
                width: 22, fontFamily: fonts.sans, fontSize: fontSize.sm,
                fontWeight: 700, color: colors.textMuted, flexShrink: 0,
              }}>
                {i + 1}
              </span>
              <span style={{
                flex: 1, minWidth: 0, fontFamily: fonts.sans, fontSize: fontSize.md,
                color: colors.textPrimary,
                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              }}>
                {teamName(teamId)}
                <span style={{ color: colors.textMuted, fontSize: fontSize.xs, marginLeft: 6 }}>
                  {row ? `${row.position}${row.position === 1 ? 'st' : row.position === 2 ? 'nd' : row.position === 3 ? 'rd' : 'th'} in ${SEASON}` : ''}
                </span>
              </span>
              <button type="button" onClick={() => move(i, -1)} disabled={i === 0}
                style={{ ...M.btnSecondary, padding: '2px 8px', opacity: i === 0 ? 0.3 : 1 }}
                aria-label={`Move ${teamName(teamId)} up`}>↑</button>
              <button type="button" onClick={() => move(i, 1)} disabled={i === effOrder.length - 1}
                style={{ ...M.btnSecondary, padding: '2px 8px', opacity: i === effOrder.length - 1 ? 0.3 : 1 }}
                aria-label={`Move ${teamName(teamId)} down`}>↓</button>
            </div>
          );
        })}

        <button
          onClick={handleSaveOrder}
          disabled={busy === 'order' || draftLocked}
          className="modal-feel-lift modal-feel-primary"
          style={{
            ...M.btnPrimary, marginTop: 8,
            ...disabledBtn(busy === 'order' || draftLocked),
          }}
        >
          {busy === 'order' ? '⏳ Saving…' : 'Save order & rounds'}
        </button>
        {draftLocked && (
          <div style={{ fontFamily: fonts.sans, fontSize: fontSize.caption, color: colors.warning, marginTop: 4 }}>
            Locked — the draft has started. Reversing it would move picks that are already made.
          </div>
        )}
      </div>

      {/* ── 6 · Open the room ── */}
      <div style={M.group}>
        <StepHeader n={6} title="Open the draft room" done={draftLocked || (board.length > 0 && picksMade >= board.length)} />
        <div style={M.descText}>
          {board.length === 0
            ? 'Save an order first — there is no board to run.'
            : onTheClock && draftLocked
              ? `${pickLabel(onTheClock)} · ${teamName(onTheClock.teamId)} on the clock. ${picksMade} of ${board.length} picks in.`
              : status === DRAFT_STATUS.FINALIZED
                ? 'Managers can browse the pool and build their boards now; the room itself is closed until you open it.'
                : `${picksMade} of ${board.length} picks in.`}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            onClick={handleOpenRoom}
            disabled={busy === 'status' || board.length === 0 || status !== DRAFT_STATUS.FINALIZED}
            className="modal-feel-lift modal-feel-primary"
            style={{
              ...M.btnPrimary, flex: 1,
              ...disabledBtn(busy === 'status' || board.length === 0 || status !== DRAFT_STATUS.FINALIZED),
            }}
          >
            {status === DRAFT_STATUS.DRAFTING ? 'Draft is open' : 'Open the draft room'}
          </button>
          <button
            onClick={() => setShowDraft(true)}
            disabled={board.length === 0}
            style={{ ...M.btnSecondary, flex: 1, ...disabledBtn(board.length === 0) }}
          >
            Open the board
          </button>
        </div>
        {status !== DRAFT_STATUS.COMPLETE && (status === DRAFT_STATUS.DRAFTING || picksMade > 0) && (
          <>
            <button
              onClick={handleRestart}
              disabled={busy === 'restart'}
              className="modal-feel-lift"
              style={{ ...M.btnDanger, marginTop: 8, ...disabledBtn(busy === 'restart') }}
            >
              {busy === 'restart' ? '⏳ Restarting…' : 'Restart the draft'}
            </button>
            <div style={{ fontFamily: fonts.sans, fontSize: fontSize.caption, color: colors.textGoldDim, marginTop: 4 }}>
              Deletes the picks made so far and closes the room. Keepers stay locked, the pool
              stays released, and managers are not asked to tag again. Use Open the board to
              undo a single pick instead.
            </div>
          </>
        )}
      </div>

      {/* ── 7 · Finish ── */}
      <div style={M.group}>
        <StepHeader n={7} title="Finish the draft" done={status === DRAFT_STATUS.COMPLETE} />
        <div style={M.descText}>
          Adds every pick to its team&apos;s roster, clears the keeper tags and ends the
          draft. Keepers are already on the rosters from step 4.
        </div>
        <button
          onClick={handleApply}
          disabled={busy === 'apply' || status !== DRAFT_STATUS.DRAFTING}
          className="modal-feel-lift"
          style={{ ...M.btnDanger, ...disabledBtn(busy === 'apply' || status !== DRAFT_STATUS.DRAFTING) }}
        >
          {busy === 'apply' ? '⏳ Finishing…'
            : status === DRAFT_STATUS.COMPLETE ? `${NEXT_SEASON} rosters are live`
            : 'Finish the draft'}
        </button>
      </div>

      {/* ── What is left, and what only a deploy can do ── */}
      <div style={M.group}>
        <div style={M.eyebrow}>Then, by hand</div>
        <ol style={{
          margin: 0, paddingLeft: 20,
          fontFamily: fonts.sans, fontSize: fontSize.sm,
          color: colors.textSecondary, lineHeight: 1.7,
        }}>
          <li>
            Import the {NEXT_SEASON} schedule (Import Schedule). It replaces the schedule
            wholesale, which is what retires {SEASON}&apos;s results from the standings.
          </li>
          <li>
            Bump <code>SEASON</code> to {NEXT_SEASON} in <code>api/_league.js</code> and
            deploy. It is a build-time constant — <code>vite.config.ts</code> stamps it into
            the page title, the share title and the app icon — and it keys the results-fetch
            URL, so it moves LAST, once nothing is left to process for {SEASON}. That one
            change is all the year needs; there is nothing else to regenerate.
          </li>
          <li>
            Nothing to do for world rankings — the OWGR sync runs itself every Monday
            evening and feeds the draft pool and free-agent lists. Glance at Data Sync →
            Scheduler status before the draft: if &quot;OWGR rankings&quot; says never run or
            is more than a week old, the cron-job.org schedule is dead, and Sync now
            there covers you until it is fixed.
          </li>
        </ol>
      </div>

      {tagTeam && (
        <Suspense fallback={null}>
          <LazyKeeperTagModal
            isOpen
            onClose={() => setTagging(null)}
            team={tagTeam}
            roster={rosters[tagTeam.id || tagTeam.name] || []}
            season={NEXT_SEASON}
            onSave={async (keepers) => {
              // A function, not teams.map(...): this runs while managers are
              // tagging their own keepers, and updateTeams persists every team
              // that differs from the freshest copy — so a render-time array
              // would write a stale copy of a team back over a tag that landed
              // a moment ago. scripts/test-write-safety.mjs guards it.
              const id = tagTeam.id || tagTeam.name;
              // A commissioner edit can land mid-draft. A keeper who has
              // already been drafted would end up on two rosters, so refuse
              // that here rather than at rollover. Undo the pick first.
              const drafted = new NameSet(draft.picks.map(p => p?.player).filter(Boolean));
              const clash = KEEPER_SLOTS.map(slot => keepers[slot]).find(n => n && drafted.has(n));
              if (clash) throw new Error(`${clash} has already been drafted — undo that pick before keeping him.`);
              await updateTeams(prev => prev.map(t => ((t.id || t.name) === id
                ? { ...t, keepers: { ...keepers, season: NEXT_SEASON, taggedAt: new Date().toISOString() } }
                : t)));
            }}
          />
        </Suspense>
      )}

      {showDraft && (
        <Suspense fallback={null}>
          <LazyDraftModal
            isOpen
            onClose={() => setShowDraft(false)}
            season={NEXT_SEASON}
            state={draft.state}
            picks={draft.picks}
            order={board}
            onTheClock={onTheClock}
            teams={teams}
            allPlayers={allPlayers}
            registry={attrIndex}
            keptNames={keptNames}
            isCommissioner
            myTeamId={null}
            onMakePick={async (slot, player) => {
              await draftApi.makePick(NEXT_SEASON, {
                overall: slot.overall, round: slot.round, pickInRound: slot.pickInRound,
                teamId: slot.teamId, originalTeamId: slot.originalTeamId,
                limited: !!slot.limited, player,
              });
            }}
            onUndoPick={(overall) => draftApi.undoPick(NEXT_SEASON, overall)}
            onTrade={(trade) => draftApi.set(NEXT_SEASON, {
              trades: [...(draft.state?.trades || []), { ...trade, at: new Date().toISOString() }],
            })}
            onUntrade={(i) => draftApi.set(NEXT_SEASON, {
              trades: (draft.state?.trades || []).filter((_, idx) => idx !== i),
            })}
          />
        </Suspense>
      )}
    </div>
  );
};

export default SeasonRolloverPanel;
