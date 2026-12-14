// src/pages/admin/KeeperYearsStep.jsx
// ============================================================================
// Years of service — verifying the star counts BEFORE keeper tagging opens.
//
// WHY THIS STEP EXISTS AT ALL
// ---------------------------
// `stars` is the number keeper eligibility is judged on: three of them and a
// limited player cannot be kept. A count one too low hands a manager a fourth
// keeper season; one too high takes away a season they are owed. Neither
// announces itself — the badge, the keeper sheet and the rollover would all
// agree on the same wrong number — so it is looked at before tagging opens.
//
// TWO MODES, CHOSEN BY THE SEASON
// -------------------------------
// The APP is the record of years of service. The rollover is what writes them
// (see keptPlayerAttrs and draftedPlayerAttrs in api/_draft.js), and every
// rollover archives the closing rosters with their stars. Before the first of
// those ran, though, the counts came from a deleted draft UI and from people
// typing, so the league's Google Sheet was kept alongside as the check.
//
//   sheet mode  KEEPER_SEED_SEASON === SEASON. The one-time 2026 → 2027 check:
//               each limited player against the sheet's asterisks, with adopt.
//   app mode    every other year. No sheet. Each limited player is checked
//               against the PREVIOUS season's archive via plausibleStars — the
//               count he can legitimately be on given what he was when that
//               season closed and what the rollover then does. A mismatch means
//               something other than the rollover moved the number.
//
// The mode follows SEASON on its own: once SEASON passes the seed's year the
// seed is ignored. That is the point of keying it, rather than leaving it to a
// "delete this file" reminder — a stale seed offered for adoption would
// overwrite a correct count with last year's.
//
// TWO RULES THIS SCREEN IS CAREFUL ABOUT
// --------------------------------------
//  1. A DECREASE only sticks through registryOverrides. The registry merges
//     stars with Math.max, so lowering one with an ordinary save changes the
//     roster entry and is then quietly undone by the next save. See
//     starCorrectionOverrides in api/_draft.js.
//  2. Nobody is demoted. Once limited, always limited is enforced everywhere
//     in this codebase, so a limited player's floor here is one star. Going
//     the other way — promoting a player the sheet lists as limited but the
//     app has as unlimited — is allowed, because that mismatch is exactly the
//     eligibility bug this step is for.
// ============================================================================

import { useEffect, useMemo, useState } from 'react';
import { useDialog } from '../DialogContext';
import { M, disabledBtn } from './adminStyles';
import { colors, fonts, fontSize, green, steel, white } from '../../theme.js';
import { NameSet } from '../../../api/_playerNames.js';
import { effectiveStars, starCorrectionOverrides, plausibleStars, KEEPER_MAX_YEARS } from '../../../api/_draft.js';
import { NameMap } from '../../../api/_playerNames.js';
import { SEASON } from '../../../api/_league.js';
import { seasonArchiveApi } from '../../api/firebase';
import { KEEPER_SEED_2026, KEEPER_SEED_SEASON, keeperSeedForTeam } from './keeperSeed2026';

// The sheet is a one-time cross-check for the season it describes. After
// SEASON moves on it is history, and the step audits against the app's own
// archive instead.
const SHEET_MODE = KEEPER_SEED_SEASON === SEASON;

// A row's state, named so the badge and the save path cannot disagree about
// what "needs attention" means.
const STATUS = {
  OK:          'ok',           // app and sheet agree
  DIFFERS:     'differs',      // both have a count, they disagree
  UNLIMITED:   'unlimited',    // sheet says limited, the app does not
  OFF_ROSTER:  'off_roster',   // seeded player is no longer on the roster
  UNSEEDED:    'unseeded',     // limited in the app, absent from the sheet
  APP:         'app',          // app mode, no prior archive to audit against
  ARCHIVE_OK:  'archive_ok',   // app mode: consistent with last season's archive
  ARCHIVE_OFF: 'archive_off',  // app mode: not a count the rollover could produce
};

const STATUS_LABEL = {
  [STATUS.OK]:         { text: 'matches the sheet', color: colors.textMuted },
  [STATUS.DIFFERS]:    { text: 'differs from the sheet', color: colors.warning },
  [STATUS.UNLIMITED]:  { text: 'unlimited in the app — the sheet has him limited', color: colors.warning },
  [STATUS.OFF_ROSTER]: { text: 'on the sheet, not on the roster — dropped since the snapshot', color: colors.textMuted },
  [STATUS.UNSEEDED]:   { text: 'limited in the app, not on the sheet', color: colors.warning },
  [STATUS.APP]:        { text: `no ${SEASON - 1} archive to check against — the app's count stands`, color: colors.textMuted },
  [STATUS.ARCHIVE_OK]: { text: `consistent with the ${SEASON - 1} archive`, color: colors.textMuted },
  [STATUS.ARCHIVE_OFF]:{ text: `not a count the rollover could produce from the ${SEASON - 1} archive`, color: colors.warning },
};
const CLEAN = new Set([STATUS.OK, STATUS.APP, STATUS.ARCHIVE_OK]);

// A local empty-row style rather than theme.emptyState: that one is a padded
// block sized for a whole card, and this sits inside a step among tight rows.
const emptyRow = {
  fontFamily: fonts.sans,
  fontSize: fontSize.sm,
  color: colors.textMuted,
  padding: '6px 9px',
};

const Stars = ({ n }) => (
  <span style={{ letterSpacing: 1, fontSize: fontSize.badge }}>
    {n > 0 ? '⭐'.repeat(n) : '—'}
  </span>
);

export const KeeperYearsStep = ({ teams = [], rosters = {}, updateTeams }) => {
  const dialog = useDialog();
  const [edits, setEdits] = useState({});   // `${teamId}::${name}` → stars
  const [saving, setSaving] = useState(false);

  // App mode audits against the previous season's archive. undefined = still
  // loading, null = there is none (or it could not be read), else a NameMap of
  // every player on a roster when that season closed. League-wide on purpose:
  // a player traded between teams last year is still the same golfer.
  const [prior, setPrior] = useState(SHEET_MODE ? null : undefined);
  useEffect(() => {
    if (SHEET_MODE) return undefined;
    let cancelled = false;
    seasonArchiveApi.get(SEASON - 1)
      .then(a => {
        if (cancelled) return;
        setPrior(a?.teams?.length
          ? new NameMap((a.teams).flatMap(t => (t.roster || []).filter(p => p?.name).map(p => [p.name, p])))
          : null);
      })
      .catch(() => { if (!cancelled) setPrior(null); });
    return () => { cancelled = true; };
  }, []);

  const keyFor = (teamId, name) => `${teamId}::${name}`;

  // Rows per team: every seeded player, then any limited player on the roster
  // the sheet does not list.
  //
  // Seed names are matched to roster names through NameSet, never with ===.
  // The sheet spells three of these players differently from the app on a good
  // day ('Ludvig Åberg', 'Nicolai Højgaard', 'Nico Echavarria'), and a string
  // compare would report every one of them as "not on the roster" and offer to
  // seed a duplicate.
  const byTeam = useMemo(() => teams.map(team => {
    const teamId = team.id || team.name;
    const roster = rosters[teamId] || [];
    const resolver = new NameSet(roster.map(p => p?.name).filter(Boolean));
    const matched = new Set();
    const rows = [];

    if (!SHEET_MODE) {
      // App mode: the roster is the subject. Every limited player, checked
      // against what last season's archive says he could have become.
      roster.filter(p => p?.limited).forEach(entry => {
        const appStars = effectiveStars(entry);
        const was = prior ? prior.get(entry.name) : null;
        const allowed = prior ? plausibleStars(was) : null;
        rows.push({
          name: entry.name, sheetName: null, entry, appStars, seedStars: null,
          status: !allowed ? STATUS.APP : allowed.has(appStars) ? STATUS.ARCHIVE_OK : STATUS.ARCHIVE_OFF,
          note: allowed && !allowed.has(appStars)
            ? `${SEASON - 1}: ${was?.limited ? `${effectiveStars(was)}⭐` : was?.unlimited ? 'blue' : 'not limited'} → expected ${[...allowed].sort().join(' or ')}⭐`
            : null,
        });
      });
      return { team, teamId, rows };
    }

    keeperSeedForTeam(teamId).forEach(seed => {
      const resolved = resolver.resolve(seed.player);
      const entry = resolved ? roster.find(p => p.name === resolved) : null;
      if (entry) matched.add(entry.name);
      const appStars = entry ? effectiveStars(entry) : null;
      let status;
      if (!entry)                         status = STATUS.OFF_ROSTER;
      else if (!entry.limited)            status = STATUS.UNLIMITED;
      else if (appStars !== seed.stars)   status = STATUS.DIFFERS;
      else                                status = STATUS.OK;
      rows.push({
        name: entry?.name || seed.player,
        sheetName: seed.player,
        entry,
        appStars,
        seedStars: seed.stars,
        status,
      });
    });

    roster
      .filter(p => p?.limited && !matched.has(p.name))
      .forEach(entry => rows.push({
        name: entry.name,
        sheetName: null,
        entry,
        appStars: effectiveStars(entry),
        seedStars: null,
        status: STATUS.UNSEEDED,
      }));

    return { team, teamId, rows };
  }), [teams, rosters, prior]);

  // What a row will be saved as: the pending edit, else what the app already
  // has. The sheet's number is a SUGGESTION until it is adopted — adopting it
  // automatically would defeat the point of the review.
  const valueFor = (teamId, row) => {
    const pending = edits[keyFor(teamId, row.name)];
    if (pending !== undefined) return pending;
    return row.appStars ?? 0;
  };

  const setValue = (teamId, row, next) => {
    // A limited player's floor is one star, not zero: zero would read as a
    // demotion to unlimited, which the league does not allow and which every
    // merge in this codebase refuses anyway.
    const floor = row.entry?.limited ? 1 : 0;
    const clamped = Math.max(floor, Math.min(9, Number(next) || 0));
    setEdits(prev => ({ ...prev, [keyFor(teamId, row.name)]: clamped }));
  };

  const adoptable = useMemo(() => byTeam.flatMap(({ teamId, rows }) =>
    rows
      .filter(r => r.seedStars !== null && r.entry && valueFor(teamId, r) !== r.seedStars)
      .map(r => ({ teamId, row: r }))
  ), [byTeam, edits]); // eslint-disable-line react-hooks/exhaustive-deps

  const adoptAll = () => {
    const next = { ...edits };
    adoptable.forEach(({ teamId, row }) => { next[keyFor(teamId, row.name)] = row.seedStars; });
    setEdits(next);
  };

  const pendingCount = useMemo(() => byTeam.reduce((n, { teamId, rows }) =>
    n + rows.filter(r => r.entry && valueFor(teamId, r) !== (r.appStars ?? 0)).length, 0),
    [byTeam, edits]); // eslint-disable-line react-hooks/exhaustive-deps

  const needsAttention = byTeam.reduce((n, { rows }) =>
    n + rows.filter(r => !CLEAN.has(r.status)).length, 0);

  const handleSave = async () => {
    setSaving(true);
    try {
      const corrected = [];
      const nextTeams = teams.map(team => {
        const teamId = team.id || team.name;
        const teamRows = byTeam.find(b => b.teamId === teamId)?.rows || [];
        const changes = new Map();
        teamRows.forEach(row => {
          if (!row.entry) return;                       // off-roster: nothing to write
          const stars = valueFor(teamId, row);
          if (stars === (row.appStars ?? 0)) return;    // untouched
          const limited = stars > 0;
          changes.set(row.name, {
            ...row.entry,
            limited,
            // Carried over, not derived from !limited. Blue is granted by the
            // unlimited keeper slot and by nothing else — a data correction
            // must not hand a player a designation his manager never spent.
            // Becoming gold clears it, the two tiers being exclusive.
            unlimited: limited ? false : !!row.entry.unlimited,
            stars: limited ? stars : 0,
          });
        });
        if (!changes.size) return team;
        corrected.push(...changes.values());
        // Only the team's OWN roster array is rewritten here. A corrected
        // player who arrived by transaction is not in it — the effective
        // roster is replayed, not stored — and for them the registry override
        // below is what carries the correction. hydratePlayer reads the index,
        // so they come back corrected either way.
        return {
          ...team,
          roster: (team.roster || []).map(p => changes.get(p.name) || p),
        };
      });

      if (!corrected.length) {
        dialog.showToast('Nothing to save — no counts changed', 'info');
        return;
      }

      // The overrides are what make a DECREASE survive. Without them the
      // registry's Math.max merge reads the old, higher count straight back
      // over the roster entry on the very next team save.
      await updateTeams(nextTeams, starCorrectionOverrides(corrected));
      setEdits({});
      dialog.showToast(`✓ ${corrected.length} star count${corrected.length === 1 ? '' : 's'} corrected`, 'success');
    } catch (err) {
      dialog.showToast('Error: ' + err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div style={M.descText}>
        The stars ARE the keeper years: {KEEPER_MAX_YEARS} closes the yellow slot. {SHEET_MODE
          ? `This is the one rollover checked against the ${KEEPER_SEED_SEASON} sheet.`
          : `The app is the record — each rollover advances the count and archives it — so every limited player is checked against the ${SEASON - 1} archive here.`}
        {' '}A count that is wrong by one silently gives or takes a keeper season.
      </div>

      <div style={M.statusRow}>
        <span style={M.statusDot(needsAttention ? colors.warning : colors.earningsGreen)} />
        <span style={{ fontFamily: fonts.sans, fontSize: fontSize.sm, color: colors.textSecondary }}>
          {prior === undefined
            ? `Reading the ${SEASON - 1} archive…`
            : needsAttention === 0
              ? (SHEET_MODE
                ? `All ${KEEPER_SEED_2026.length} limited players match the sheet`
                : prior
                  ? `All ${byTeam.reduce((n, b) => n + b.rows.length, 0)} limited players are consistent with the ${SEASON - 1} archive`
                  : `No ${SEASON - 1} archive found — nothing to check against, the app's counts stand`)
              : `${needsAttention} row${needsAttention === 1 ? '' : 's'} need a look`}
        </span>
      </div>

      {byTeam.map(({ team, teamId, rows }) => (
        <div key={teamId} style={{ marginBottom: 12 }}>
          <div style={{
            fontFamily: fonts.sans, fontSize: fontSize.xs, fontWeight: 700,
            letterSpacing: '1.6px', textTransform: 'uppercase',
            color: colors.textMuted, marginBottom: 5,
          }}>
            {team.name}
          </div>

          {rows.length === 0 ? (
            <div style={emptyRow}>No limited players.</div>
          ) : rows.map(row => {
            const value = valueFor(teamId, row);
            const changed = row.entry && value !== (row.appStars ?? 0);
            const atCap = value >= KEEPER_MAX_YEARS;
            const label = STATUS_LABEL[row.status];
            return (
              <div
                key={row.name}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8,
                  padding: '7px 9px', marginBottom: 3, borderRadius: 4,
                  background: changed ? green(0.08) : white(0.025),
                  border: `1px solid ${changed ? green(0.4) : colors.borderSubtle}`,
                  opacity: row.entry ? 1 : 0.5,
                }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{
                    fontFamily: fonts.sans, fontSize: fontSize.md,
                    color: row.entry?.limited || value > 0 ? colors.textGold : steel(0.9),
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  }}>
                    {row.name}
                    {/* The sheet's spelling, when it differs — so a matched-by-
                        identity row is visibly a match and not a mystery. */}
                    {row.sheetName && row.sheetName !== row.name && (
                      <span style={{ color: colors.textMuted, fontSize: fontSize.xs }}> (sheet: {row.sheetName})</span>
                    )}
                  </div>
                  <div style={{ fontFamily: fonts.sans, fontSize: fontSize.xs, color: label.color }}>
                    {row.note || label.text}
                    {atCap && row.entry && (
                      <span style={{ color: colors.warning }}> · at the cap, cannot be kept</span>
                    )}
                  </div>
                </div>

                {/* What the sheet says, and a one-tap adopt for this row. */}
                {row.seedStars !== null && (
                  <button
                    type="button"
                    onClick={() => row.entry && setValue(teamId, row, row.seedStars)}
                    disabled={!row.entry || value === row.seedStars}
                    title={row.entry ? `Use the sheet's ${row.seedStars}` : 'Not on the roster'}
                    style={{
                      ...M.btnSecondary, padding: '3px 8px', flexShrink: 0,
                      ...disabledBtn(!row.entry || value === row.seedStars),
                    }}
                  >
                    sheet <Stars n={row.seedStars} />
                  </button>
                )}

                {row.entry && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                    <button
                      type="button" aria-label={`One fewer star for ${row.name}`}
                      onClick={() => setValue(teamId, row, value - 1)}
                      style={{ ...M.btnSecondary, padding: '2px 8px' }}
                    >−</button>
                    <span style={{
                      minWidth: 52, textAlign: 'center',
                      fontFamily: fonts.sans, fontSize: fontSize.sm,
                      color: atCap ? colors.warning : colors.textPrimary,
                    }}>
                      <Stars n={value} />
                    </span>
                    <button
                      type="button" aria-label={`One more star for ${row.name}`}
                      onClick={() => setValue(teamId, row, value + 1)}
                      style={{ ...M.btnSecondary, padding: '2px 8px' }}
                    >+</button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}

      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
        {SHEET_MODE && (
          <button
            type="button"
            onClick={adoptAll}
            disabled={adoptable.length === 0}
            style={{ ...M.btnSecondary, flex: 1, ...disabledBtn(adoptable.length === 0) }}
          >
            {adoptable.length === 0
              ? 'Nothing left to adopt'
              : `Adopt the sheet for ${adoptable.length} row${adoptable.length === 1 ? '' : 's'}`}
          </button>
        )}
        <button
          type="button"
          onClick={handleSave}
          disabled={saving || pendingCount === 0}
          className="modal-feel-lift modal-feel-primary"
          style={{ ...M.btnPrimary, flex: 1, ...disabledBtn(saving || pendingCount === 0) }}
        >
          {saving ? '⏳ Saving…' : pendingCount === 0 ? 'No changes' : `Save ${pendingCount} change${pendingCount === 1 ? '' : 's'}`}
        </button>
      </div>
    </div>
  );
};

export default KeeperYearsStep;
