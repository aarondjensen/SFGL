import { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { storage } from '../api';
// Firebase API surface, imported statically and on purpose.
//
// Ten of the functions below used to `await import('../api/firebase')` on every
// call, which read as deliberate code-splitting and was not: this same file
// imports playerRankingsApi statically, so the module was already in the entry
// chunk and every one of those awaits resolved an already-evaluated module.
// The build even warned about it. useLeague fetches from Firestore on mount, so
// there is nothing to defer — the pretence just made ten call sites async for
// no reason and hid the fact that Firebase is genuinely on the critical path.
import {
  teamsApi,
  tournamentsApi,
  transactionsApi,
  settingsApi,
  playerStatsApi,
  headshotsApi,
  playerRankingsApi,
  sfglDataApi,
  playerRegistryApi,
} from '../api/firebase';
import { isTournamentLocked, isLineupEditingOpen, isFreeAgentWindowOpen, isWaiverWindowOpen, setTeamRegistry } from '../utils';
import { buildPlayerAttributeIndex, setPlayerRegistry, getPlayerRegistry, hydratedRoster } from '../utils/sharedHelpers';
import { mergeHeadshotEntry } from '../utils/headshotUtils';
import { deepEqual, changedFields as diffFields } from '../utils/deepEqual';

// ============================================================================
// useLeague — central state manager for all league data
// ============================================================================
//
// This is the original pre-Wave-7 implementation, with two purely additive
// changes:
//   1. `refetch()` — exposed via the hook return so PullToRefresh can re-pull
//      from Firebase without a full page reload. Original didn't have this.
//   2. `loadErrors` — array of collection names that failed to load. Purely
//      informational; doesn't change loading behaviour.
//
// What this version DELIBERATELY DOES NOT have (after Wave 7 rollback):
//   - Per-call timeouts → caused mobile to fail-fast on slow but working
//     fetches; reverted
//   - Retry-on-null → only useful with timeouts which were the bug; reverted
//   - 20-second watchdog → cut off legit slow loads; reverted
//   - visibilitychange refetch → can be re-added separately later; for now we
//     stay close to the original to be sure we have a working baseline
//   - usePersistentState export → was unused
//
// Cascade still works: Firebase → sfgl_data → localStorage.
// Each Firebase call has no timeout — if it takes 30 seconds, we wait. If it
// errors, we fall through to the next tier. This is the original contract.
// ============================================================================
// Synchronous localStorage read for warm-open seeding (see below). Kept tiny
// and dependency-free so it can run inside useState initializers.
const readLocalSync = (key) => {
  try {
    if (typeof localStorage === 'undefined') return null;
    const item = localStorage.getItem(key);
    return item ? JSON.parse(item) : null;
  } catch { return null; }
};

export const useLeague = (STORAGE_KEYS) => {
  // ── Warm-open seed (stale-while-revalidate) ──────────────────────────────
  // Returning visitors already have the last-known league data in localStorage
  // (the app writes it on every update and load). Seed React state from it
  // synchronously so the UI paints IMMEDIATELY on reopen, then revalidate
  // against Firebase in the background (loadFromFirebase, below). First-ever
  // visitors have no cache → state starts empty and the splash shows as before.
  const [teams,               setTeams]               = useState(() => readLocalSync(STORAGE_KEYS.TEAMS) || []);
  const [tournaments,         setTournaments]         = useState(() => readLocalSync(STORAGE_KEYS.TOURNAMENTS) || []);
  const [transactions,        setTransactions]        = useState(() => readLocalSync(STORAGE_KEYS.TRANSACTIONS) || []);
  const [settings,            setSettings]            = useState(() => readLocalSync(STORAGE_KEYS.SETTINGS) || { commissioner: 'Detroit Rock City', currentSegment: 'West Coast Swing' });
  const [globalPlayerStats,   setGlobalPlayerStats]   = useState(() => readLocalSync(STORAGE_KEYS.GLOBAL_PLAYER_STATS) || {});
  const [allPlayers,          setAllPlayers]          = useState(() => readLocalSync(STORAGE_KEYS.PLAYER_RANKINGS)?.players || []);
  const [rankingsLastUpdated, setRankingsLastUpdated] = useState(() => readLocalSync(STORAGE_KEYS.PLAYER_RANKINGS)?.lastUpdated || null);
  const [headshots,           setHeadshots]           = useState(() => readLocalSync(STORAGE_KEYS.HEADSHOTS) || {});
  // If we already have cached teams, don't block first paint on the network:
  // start loading=false and let the background revalidation update state.
  const [loading,             setLoading]             = useState(() => {
    const cached = readLocalSync(STORAGE_KEYS.TEAMS);
    return !(Array.isArray(cached) && cached.length > 0);
  });
  const [isSyncing,           setIsSyncing]           = useState(false);
  // Firestore writes that failed, keyed by label ('teams', 'transactions', …).
  // Each holds a closure that repeats the exact write. Local state is updated
  // optimistically before any write, so without this a rejected write (rules
  // denial, expired token, offline) left the UI showing a save that never
  // happened — the worst possible outcome right before a lineup lock.
  const [saveFailures,        setSaveFailures]        = useState({});
  const [loadErrors,          setLoadErrors]          = useState([]);

  // Core loader. Extracted as useCallback so refetch() can call it.
  //
  // Two-tier load so first paint isn't held hostage by the heavy collections:
  //   • Tier 1 (awaited): teams, tournaments, transactions, settings, registry
  //     — everything the default Standings view needs. The splash lifts as soon
  //     as these resolve.
  //   • Tier 2 (background, NOT awaited): player stats, headshots, and the
  //     ~600-player rankings — large payloads only the Rosters/Admin tabs need.
  //     They stream in and update state after the app is already interactive.
  //
  // Cascade per collection is unchanged: Firebase → sfgl_data → localStorage.
  // No timeouts. No retries. No watchdog. Original contract otherwise.
  //
  // Two waste removals vs. the previous version:
  //   1. The registry read now joins the Tier-1 Promise.all instead of running
  //      as a separate sequential round-trip afterward.
  //   2. The sfgl_data disaster-recovery fallback is fetched ONLY when a core
  //      collection comes back empty (it used to be fetched on every load,
  //      adding a wasted sequential multi-doc read to the happy path).
  const loadFromFirebase = useCallback(async (isRefetch = false) => {
    const errors = [];
    try {
      console.log(`[useLeague] ${isRefetch ? 'Refetching' : 'Loading'} from Firebase...`);

      // ── Tier 1: first-paint-critical collections + registry, in parallel ──
      // Each call has .catch that logs and returns null. If a call hangs we
      // wait; if it rejects we fall through to the fallbacks below.
      //
      // On the INITIAL load these four read from the device's Firestore cache
      // when it has a copy, and the realtime subscriptions attached below
      // deliver whatever changed since — so a relaunch pays for the delta
      // instead of re-downloading every team, tournament and transaction. A
      // REFETCH (pull-to-refresh, or the subscription-failure recovery below)
      // forces the server, because a manual refresh should mean what it says.
      const read = { fromServer: isRefetch };
      const [
        firebaseTeams,
        firebaseTournaments,
        firebaseTransactions,
        firebaseSettings,
        firebaseRegistry,
      ] = await Promise.all([
        teamsApi.getAll(read).catch((e)        => { console.error('[useLeague] teams:', e);        errors.push('teams');        return null; }),
        tournamentsApi.getAll(read).catch((e)  => { console.error('[useLeague] tournaments:', e);  errors.push('tournaments');  return null; }),
        transactionsApi.getAll(read).catch((e) => { console.error('[useLeague] transactions:', e); errors.push('transactions'); return null; }),
        settingsApi.getAll(read).catch((e)     => { console.error('[useLeague] settings:', e);     errors.push('settings');     return null; }),
        playerRegistryApi.get().catch(()   => null),
      ]);

      // sfgl_data disaster-recovery fallback — fetched ONLY if a core collection
      // is missing (Firebase unreachable/empty). Skipped entirely on a healthy
      // load, removing a wasted sequential read from the critical path.
      const coreMissing =
        !(firebaseTeams?.length > 0) ||
        !(firebaseTournaments?.length > 0) ||
        !(firebaseTransactions?.length > 0) ||
        !(firebaseSettings && Object.keys(firebaseSettings).length > 0);
      const sfglFallback = coreMissing
        ? await sfglDataApi.getMany([
            STORAGE_KEYS.TEAMS,
            STORAGE_KEYS.TOURNAMENTS,
            STORAGE_KEYS.TRANSACTIONS,
            STORAGE_KEYS.SETTINGS,
            STORAGE_KEYS.GLOBAL_PLAYER_STATS,
          ]).catch(() => ({}))
        : {};

      // Cascade for each collection: Firebase → sfgl_data → localStorage.
      // (The localStorage tier is already reflected in state via the warm-open
      // seed above, so a fall-through simply keeps the seeded value.)

      let resolvedTeams = null;
      if (firebaseTeams?.length > 0) {
        resolvedTeams = firebaseTeams;
        setTeams(firebaseTeams);
        console.log(`✓ Loaded ${firebaseTeams.length} teams from Firebase`);
      } else if (sfglFallback[STORAGE_KEYS.TEAMS]?.length > 0) {
        resolvedTeams = sfglFallback[STORAGE_KEYS.TEAMS];
        setTeams(resolvedTeams);
        console.log(`✓ Loaded ${resolvedTeams.length} teams from sfgl_data`);
      } else {
        const localTeams = await storage.get(STORAGE_KEYS.TEAMS, null);
        if (localTeams && !isRefetch) { resolvedTeams = localTeams; setTeams(localTeams); }
      }

      let resolvedTournaments = null;
      if (firebaseTournaments?.length > 0) {
        resolvedTournaments = firebaseTournaments;
        setTournaments(firebaseTournaments);
        console.log(`✓ Loaded ${firebaseTournaments.length} tournaments from Firebase`);
      } else if (sfglFallback[STORAGE_KEYS.TOURNAMENTS]?.length > 0) {
        resolvedTournaments = sfglFallback[STORAGE_KEYS.TOURNAMENTS];
        setTournaments(resolvedTournaments);
        console.log(`✓ Loaded ${resolvedTournaments.length} tournaments from sfgl_data`);
      } else {
        const localTournaments = await storage.get(STORAGE_KEYS.TOURNAMENTS, null);
        if (localTournaments && !isRefetch) { resolvedTournaments = localTournaments; setTournaments(localTournaments); }
      }

      if (firebaseTransactions?.length > 0) {
        setTransactions(firebaseTransactions);
        console.log(`✓ Loaded ${firebaseTransactions.length} transactions from Firebase`);
      } else if (sfglFallback[STORAGE_KEYS.TRANSACTIONS]?.length > 0) {
        setTransactions(sfglFallback[STORAGE_KEYS.TRANSACTIONS]);
        console.log(`✓ Loaded ${sfglFallback[STORAGE_KEYS.TRANSACTIONS].length} transactions from sfgl_data`);
      } else {
        const localTransactions = await storage.get(STORAGE_KEYS.TRANSACTIONS, null);
        if (localTransactions && !isRefetch) setTransactions(localTransactions);
      }

      if (firebaseSettings && Object.keys(firebaseSettings).length > 0) {
        setSettings(firebaseSettings);
        console.log(`✓ Loaded settings from Firebase`);
      } else if (sfglFallback[STORAGE_KEYS.SETTINGS] && Object.keys(sfglFallback[STORAGE_KEYS.SETTINGS]).length > 0) {
        setSettings(sfglFallback[STORAGE_KEYS.SETTINGS]);
        console.log(`✓ Loaded settings from sfgl_data`);
      } else {
        const localSettings = await storage.get(STORAGE_KEYS.SETTINGS, null);
        if (localSettings && !isRefetch) setSettings(localSettings);
      }

      // ── Durable player registry (single source of truth for SFGL attributes) ──
      // Merge the persisted registry with the just-loaded rosters + results
      // history, then cache it (for hydration everywhere) and persist the union.
      // The merge only ever adds/corrects (limited never downgrades; tallies take
      // the max), so it's monotonic and safe — a player is captured the first
      // time they're seen on any roster and never lost afterward.
      try {
        const regTeams = resolvedTeams || readLocalSync(STORAGE_KEYS.TEAMS) || [];
        const regTournaments = resolvedTournaments || readLocalSync(STORAGE_KEYS.TOURNAMENTS) || [];
        const mergedRegistry = buildPlayerAttributeIndex(regTeams, regTournaments, firebaseRegistry || {});
        setPlayerRegistry(mergedRegistry);
        playerRegistryApi.set(mergedRegistry).catch((e) => console.warn('[useLeague] registry persist skipped:', e));
      } catch (e) {
        console.warn('[useLeague] registry seed skipped:', e);
      }

      setLoadErrors(errors);

      if (errors.length === 0) {
        console.log('[useLeague] ✓ Tier-1 data loaded successfully');
      } else {
        console.warn(`[useLeague] ⚠ Failed to load from Firebase: ${errors.join(', ')} (used local fallback)`);
      }

      // ── Tier 2: heavy, non-critical collections — background, NOT awaited ──
      // Player stats, headshots, and the ~600-player rankings only matter to
      // the Rosters/Admin tabs. Loading them here (after Tier 1 has already let
      // the splash lift) keeps them off the first-paint critical path. Failures
      // fall back to the seeded localStorage values already in state.
      (async () => {
        try {
          // All three of these are projections of the SAME /players collection
          // (stats map, headshot map, rankings list). Issued together on
          // purpose: playersApi.getAll() single-flights the underlying read, so
          // this Promise.all costs one collection read, not three. Keep them in
          // one Promise.all — awaiting them in sequence would defeat the
          // coalescing and go back to three round trips.
          const [firebaseStats, firebaseHeadshots, firebaseRankings] = await Promise.all([
            playerStatsApi.getAll().catch((e) => { console.error('[useLeague] stats:', e);     return null; }),
            headshotsApi.getAll().catch((e)   => { console.error('[useLeague] headshots:', e); return null; }),
            playerRankingsApi.getAll().catch((e)          => { console.error('[useLeague] rankings:', e);  return null; }),
          ]);

          if (firebaseStats && Object.keys(firebaseStats).length > 0) {
            setGlobalPlayerStats(firebaseStats);
            console.log(`✓ Loaded ${Object.keys(firebaseStats).length} player stats from Firebase`);
          } else if (sfglFallback[STORAGE_KEYS.GLOBAL_PLAYER_STATS] && Object.keys(sfglFallback[STORAGE_KEYS.GLOBAL_PLAYER_STATS]).length > 0) {
            setGlobalPlayerStats(sfglFallback[STORAGE_KEYS.GLOBAL_PLAYER_STATS]);
          }

          if (firebaseHeadshots && Object.keys(firebaseHeadshots).length > 0) {
            // MERGE, never replace.
            //
            // This is Tier 2 — deliberately NOT awaited — so it lands a second
            // or two AFTER App.jsx's headshot effect has resolved every
            // rostered player through /api/headshots and merged the ids into
            // state. A wholesale setHeadshots(firebaseHeadshots) threw all of
            // that away, and any player whose /players/{name} doc doesn't
            // carry an id yet simply VANISHED from the map (getHeadshotsMap
            // omits players with no id fields at all) — an initials avatar for
            // the rest of the session.
            //
            // Which side wins the race depends on how the app was opened, and
            // that is exactly why this looked intermittent:
            //   • cold open (empty localStorage) — `loading` starts true, so
            //     the headshot fetch doesn't start until Tier 1 resolves and
            //     usually lands LAST. Headshots work.
            //   • warm open (returning visitor, teams seeded from
            //     localStorage) — `loading` starts false, so the headshot
            //     fetch fires at mount and returns from the CDN in
            //     milliseconds, while Tier 2 is still reading ~600 player docs.
            //     Tier 2 lands last and wipes the map. Headshots gone, and
            //     nothing re-populates them.
            //
            // Firestore still wins field-by-field wherever it HAS a value (it
            // holds the commish's headshot_url pin); anything it is silent
            // about keeps whatever we already resolved.
            setHeadshots(prev => {
              const next = { ...(prev || {}) };
              Object.entries(firebaseHeadshots).forEach(([name, entry]) => {
                next[name] = mergeHeadshotEntry(next[name], entry);
              });
              return next;
            });
            console.log(`✓ Merged ${Object.keys(firebaseHeadshots).length} headshots from Firebase`);
          }

          if (firebaseRankings?.length > 0) {
            setAllPlayers(firebaseRankings);
            const lastUpdated = await playerRankingsApi.getLastUpdated().catch(() => null);
            setRankingsLastUpdated(lastUpdated);
            console.log(`✓ Loaded ${firebaseRankings.length} players from Firebase`);
          }

          console.log('[useLeague] ✓ Tier-2 background load complete');
        } catch (e) {
          console.warn('[useLeague] tier-2 background load skipped:', e);
        }
      })();
    } catch (e) {
      console.error('[useLeague] Catastrophic load error:', e);
      // Complete fallback to localStorage on initial load only
      if (!isRefetch) {
        try {
          const [teamsData, tournamentsData, transactionsData, settingsData, statsData, headshotsData, rankingsData] =
            await Promise.all([
              storage.get(STORAGE_KEYS.TEAMS, null),
              storage.get(STORAGE_KEYS.TOURNAMENTS, null),
              storage.get(STORAGE_KEYS.TRANSACTIONS, null),
              storage.get(STORAGE_KEYS.SETTINGS, null),
              storage.get(STORAGE_KEYS.GLOBAL_PLAYER_STATS, null),
              storage.get(STORAGE_KEYS.HEADSHOTS, null),
              storage.get(STORAGE_KEYS.PLAYER_RANKINGS, null),
            ]);
          if (teamsData)        setTeams(teamsData);
          if (tournamentsData)  setTournaments(tournamentsData);
          if (transactionsData) setTransactions(transactionsData);
          if (settingsData)     setSettings(settingsData);
          if (statsData)        setGlobalPlayerStats(statsData);
          if (headshotsData)    setHeadshots(headshotsData);
          if (rankingsData?.players) {
            setAllPlayers(rankingsData.players);
            setRankingsLastUpdated(rankingsData.lastUpdated);
          }
          setLoadErrors(['teams', 'tournaments', 'transactions', 'settings']);
        } catch (innerErr) {
          console.error('[useLeague] localStorage fallback failed:', innerErr);
        }
      }
    }
  }, [STORAGE_KEYS]);

  // Initial load. loadFromFirebase resolves as soon as Tier 1 is in hand (the
  // Tier-2 heavy load continues in the background), so the splash lifts on the
  // critical collections alone. On a warm open, loading already started false.
  useEffect(() => {
    loadFromFirebase(false).finally(() => setLoading(false));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Manual refetch — for PullToRefresh
  const refetch = useCallback(() => loadFromFirebase(true), [loadFromFirebase]);

  // loadErrors means "this collection is currently stale", not "this collection
  // failed once at boot" — the UI banner reads it as the former. A subscription
  // delivering a real snapshot IS a successful load, so it retires the entry;
  // without this, a load that failed and then quietly self-healed over the
  // realtime channel would leave a "showing your last saved data" warning up
  // over data that is in fact live.
  const clearLoadError = useCallback((name) => {
    setLoadErrors(prev => (prev.includes(name) ? prev.filter(f => f !== name) : prev));
  }, []);

  // Wave 8: real-time Firestore subscriptions. After initial cascade load
  // completes, attach onSnapshot listeners so any server-side change (cron
  // processing waivers, results processing, settings change from another
  // device, etc.) shows up immediately without a page refresh. Initial load
  // path (Firebase → sfgl_data → localStorage) is unchanged — this is purely
  // additive. If the initial Firebase load failed and we're showing local
  // fallback data, the subscription will quietly start populating fresh data
  // as soon as Firebase becomes reachable.
  useEffect(() => {
    if (loading) return; // wait until initial cascade load resolves

    let cancelled = false;
    const unsubs = [];

    (async () => {
      try {
        if (cancelled) return;

        unsubs.push(teamsApi.subscribe(next => {
          // Defensive: only update if next is a non-empty array. Firestore
          // can briefly emit an empty snapshot during reconnect; we don't
          // want that to wipe local state.
          if (Array.isArray(next) && next.length > 0) { setTeams(next); clearLoadError('teams'); }
        }));

        unsubs.push(transactionsApi.subscribe(next => {
          // No length guard here, unlike the three around it. Transactions are
          // the one collection that can legitimately BE empty — at the start of
          // a season, or when the season's only transaction is undone — and
          // swallowing that would leave a deleted row on everyone else's
          // screen. The meaningless-empty case (a reconnect blip, or a device
          // whose cache hasn't filled yet) is filtered inside
          // transactionsApi.subscribe, which can tell the two apart.
          if (Array.isArray(next)) { setTransactions(next); clearLoadError('transactions'); }
        }));

        unsubs.push(tournamentsApi.subscribe(next => {
          if (Array.isArray(next) && next.length > 0) { setTournaments(next); clearLoadError('tournaments'); }
        }));

        unsubs.push(settingsApi.subscribe(next => {
          if (next && typeof next === 'object' && Object.keys(next).length > 0) { setSettings(next); clearLoadError('settings'); }
        }));

        console.log('[useLeague] ✓ Real-time subscriptions active');
      } catch (e) {
        console.error('[useLeague] subscription setup failed:', e);
        // The Tier-1 load above may have painted from this device's Firestore
        // cache on the understanding that these listeners would immediately
        // reconcile it. They didn't attach, so nothing is going to — go back to
        // the server once rather than sit on a snapshot of unknown age.
        if (!cancelled) loadFromFirebase(true).catch(() => {});
      }
    })();

    return () => {
      cancelled = true;
      unsubs.forEach(u => { try { u && u(); } catch {} });
    };
    // clearLoadError is a stable useCallback with no deps — listed so the
    // linter can see it, not because it can change and re-attach the listeners.
  }, [loading, loadFromFirebase, clearLoadError]);

  // Keep the team-abbreviation registry pointed at the current teams. Display
  // abbreviations resolve name -> team -> team.abbr, so a rename has to be
  // visible here or the label reverts to auto-initials until the next reload.
  useEffect(() => { setTeamRegistry(teams); }, [teams]);

  // ── Refs for stable updater dependencies ──────────────────────────────
  const teamsRef        = useRef(teams);
  const tournamentsRef  = useRef(tournaments);
  const transactionsRef = useRef(transactions);
  const settingsRef     = useRef(settings);
  const statsRef        = useRef(globalPlayerStats);
  const headshotsRef    = useRef(headshots);
  useEffect(() => { teamsRef.current = teams; },               [teams]);
  useEffect(() => { tournamentsRef.current = tournaments; },   [tournaments]);
  useEffect(() => { transactionsRef.current = transactions; }, [transactions]);
  useEffect(() => { settingsRef.current = settings; },         [settings]);
  useEffect(() => { statsRef.current = globalPlayerStats; },   [globalPlayerStats]);
  useEffect(() => { headshotsRef.current = headshots; },       [headshots]);

  // ── Persisted updaters ─────────────────────────────────────────────────
  //
  // Concurrency contract (July 2026 fix):
  //   • updateTeams resolves against teamsRef.current, syncs the ref
  //     IMMEDIATELY (not in a post-render effect), and persists ONLY the team
  //     docs that actually changed relative to that base — one setDoc per
  //     changed team, never the whole collection, never any deletes. A stale
  //     in-memory copy of the OTHER teams therefore can't revert a concurrent
  //     manager's edit to them.
  //   • updateTeam(teamId, patch) is the preferred path for single-team edits
  //     (lineup toggles, add/drop, name/pref edits): it applies the patch to
  //     the FRESHEST copy of that team (teamsRef, kept live by the realtime
  //     subscription) and writes only the changed fields of that one doc.
  //   • teamsApi.replaceAll (full replace + delete-missing) is reserved for
  //     explicit commissioner bulk operations via updateTeams(next, null,
  //     { bulk: true }).

  // Run a Firestore write; on failure record it (with a retry) for the UI
  // instead of only logging. A later success for the same label clears it.
  const lastRegistryWrittenRef = useRef(null);

  const guardedWrite = useCallback(async (label, fn) => {
    try {
      await fn();
      setSaveFailures(f => {
        if (!(label in f)) return f;
        const { [label]: _cleared, ...rest } = f;
        return rest;
      });
      return true;
    } catch (e) {
      console.error(`[useLeague] ${label} write failed:`, e);
      setSaveFailures(f => ({
        ...f,
        [label]: { message: e?.code || e?.message || 'write failed', retry: () => guardedWrite(label, fn) },
      }));
      return false;
    }
  }, []);

  const dismissSaveFailures = useCallback(() => setSaveFailures({}), []);
  const retrySaveFailures = useCallback(async () => {
    const pending = Object.values(saveFailures);
    setIsSyncing(true);
    try { await Promise.all(pending.map(f => f.retry())); } finally { setIsSyncing(false); }
  }, [saveFailures]);

  const registryUpkeep = useCallback(async (resolvedTeams, registryOverrides) => {
    // Keep the durable registry fresh at the team-save chokepoint, so a
    // player's attributes are captured before they can ever be dropped.
    // Monotonic merge (limited never downgrades; tallies take the max).
    try {
      const merged = buildPlayerAttributeIndex(resolvedTeams, tournamentsRef.current, getPlayerRegistry());
      // Authoritative overrides: some operations must DECREASE a monotonic
      // tally (e.g. reversing a mulligan pulls a player's start/earnings
      // back). The max-merge above would re-inflate it, so force-set the
      // corrected values here. Callers pass { playerName: { starts, ... } }.
      // Because the roster is corrected to the same value in `resolvedTeams`,
      // future saves stay put (max(corrected, corrected) === corrected).
      // Works for off-roster players too.
      if (registryOverrides) {
        for (const [name, attrs] of Object.entries(registryOverrides)) {
          merged[name] = { ...(merged[name] || {}), ...attrs };
        }
      }
      setPlayerRegistry(merged);
      // Skip the write when nothing changed. This runs on EVERY roster and
      // lineup save by every manager and rewrites the whole shared document,
      // so most calls were last-writer-wins overwrites carrying no new
      // information — each one a chance to clobber another manager's merge.
      if (!deepEqual(lastRegistryWrittenRef.current, merged)) {
        lastRegistryWrittenRef.current = merged;
        playerRegistryApi.set(merged).catch((e) => {
          // Non-fatal (the registry is rebuilt from rosters on the next save),
          // but no longer invisible. Forget the cached value so it is retried.
          lastRegistryWrittenRef.current = null;
          console.warn('[useLeague] player-registry write failed:', e?.code || e?.message || e);
        });
      }
    } catch (e) {
      console.warn('[useLeague] registry upkeep skipped:', e);
    }
  }, []);

  const updateTeams = useCallback(async (next, registryOverrides = null, options = {}) => {
    const base = teamsRef.current;
    const resolved = typeof next === 'function' ? next(base) : next;
    // Sync the ref NOW, not in the post-render effect: two updates in the
    // same tick must see each other's result, or the first one is lost.
    teamsRef.current = resolved;
    setTeams(resolved);
    await registryUpkeep(resolved, registryOverrides);
    // localStorage backup FIRST: a Firestore batch commit never resolves while
    // offline, so writing the backup after it meant offline edits were never
    // backed up at all.
    try { await storage.set(STORAGE_KEYS.TEAMS, resolved); } catch (e) {
      console.error('[useLeague] teams local backup failed:', e);
    }
    setIsSyncing(true);
    try {
      await guardedWrite('teams', async () => {
        if (options.bulk) {
          // Explicit commissioner bulk replace — the only path that may delete.
          await teamsApi.replaceAll(resolved);
        } else {
          const baseByKey = new Map(base.map(t => [t.id || t.name, t]));
          const changed = resolved.filter(t => {
            const prev = baseByKey.get(t.id || t.name);
            return !prev || !deepEqual(prev, t);
          });
          if (resolved.length < base.length) {
            console.warn('[useLeague] updateTeams: team removal detected — deletions are skipped outside bulk mode');
          }
          if (changed.length) await teamsApi.upsertMany(changed);
        }
      });
    } finally {
      setIsSyncing(false);
    }
  }, [STORAGE_KEYS.TEAMS, registryUpkeep, guardedWrite]);

  // Single-team edit: patch is an object merged onto the team, or a function
  // of the CURRENT team (freshest copy — teamsRef is kept live by the realtime
  // subscription). Persists only the changed fields of that one doc, so
  // concurrent managers editing different teams — or even different fields of
  // the same team — can't clobber each other.
  const updateTeam = useCallback(async (teamId, patch, registryOverrides = null) => {
    const base = teamsRef.current;
    const idx = base.findIndex(t => (t.id || t.name) === teamId);
    if (idx === -1) {
      console.warn(`[useLeague] updateTeam: unknown team "${teamId}" — nothing saved`);
      return;
    }
    const prev = base[idx];
    const updatedTeam = typeof patch === 'function' ? patch(prev) : { ...prev, ...patch };
    const resolved = base.map((t, i) => (i === idx ? updatedTeam : t));
    teamsRef.current = resolved;
    setTeams(resolved);
    await registryUpkeep(resolved, registryOverrides);
    try { await storage.set(STORAGE_KEYS.TEAMS, resolved); } catch (e) {
      console.error('[useLeague] teams local backup failed:', e);
    }
    setIsSyncing(true);
    try {
      await guardedWrite('teams', async () => {
        const removedField = Object.keys(prev).some(k => !(k in updatedTeam));
        if (removedField) {
          // set+merge can't delete fields — replace the whole doc instead.
          await teamsApi.upsertMany([updatedTeam]);
        } else {
          const changed = diffFields(prev, updatedTeam);
          if (Object.keys(changed).length) await teamsApi.update(teamId, changed);
        }
      });
    } finally {
      setIsSyncing(false);
    }
  }, [STORAGE_KEYS.TEAMS, registryUpkeep, guardedWrite]);

  const updateTournaments = useCallback(async (next) => {
    const resolved = typeof next === 'function' ? next(tournamentsRef.current) : next;
    tournamentsRef.current = resolved; // sync now — see updateTeams
    setTournaments(resolved);
    setIsSyncing(true);
    try {
      const ok = await guardedWrite('tournaments', () => tournamentsApi.setAll(resolved));
      try { await storage.set(STORAGE_KEYS.TOURNAMENTS, resolved); } catch (e) {
        if (ok) console.warn('[useLeague] tournaments local backup failed:', e);
      }
    } finally {
      setIsSyncing(false);
    }
  }, [STORAGE_KEYS.TOURNAMENTS, guardedWrite]);

  // opts.deleted: transactions (or id/txId strings) the caller explicitly
  // removed. sync() is upsert-only — it never infers deletion from a row's
  // absence (a stale local array must not delete other managers' recent
  // transactions) — so delete/undo flows MUST pass what they removed here.
  const updateTransactions = useCallback(async (next, opts = {}) => {
    const resolved = typeof next === 'function' ? next(transactionsRef.current) : next;
    transactionsRef.current = resolved; // sync now — see updateTeams
    setTransactions(resolved);
    await guardedWrite('transactions', async () => {
      if (opts.deleted && opts.deleted.length > 0) {
        await transactionsApi.delete(opts.deleted);
      }
      await transactionsApi.sync(resolved);
    });
    storage.set(STORAGE_KEYS.TRANSACTIONS, resolved).catch(e =>
      console.error('[useLeague] transactions backup failed:', e)
    );
  }, [STORAGE_KEYS.TRANSACTIONS, guardedWrite]);

  const updateSettings = useCallback(async (next) => {
    const resolved = typeof next === 'function' ? next(settingsRef.current) : next;
    settingsRef.current = resolved; // sync now — see updateTeams
    setSettings(resolved);
    // One batch. This used to loop `await settingsApi.set(key, value)` over
      // every key — roughly twenty sequential round trips to flip one
      // checkbox, and because league_settings has a live onSnapshot listener,
      // twenty separate emissions of the whole settings object back into the
      // app. A batch commits once and emits once.
      //
      // Every key is still written, not just the changed ones: rewriting the
      // whole object is what restores a settings doc that is missing on the
      // server but present in local state, and dropping that repair to save a
      // few document writes is not a trade worth making a few times a season.
    await guardedWrite('settings', async () => {
      await settingsApi.setMany(resolved);
    });
    try { await storage.set(STORAGE_KEYS.SETTINGS, resolved); } catch { /* backup only */ }
  }, [STORAGE_KEYS.SETTINGS, guardedWrite]);

  const updateGlobalStats = useCallback(async (next) => {
    const resolved = typeof next === 'function' ? next(statsRef.current) : next;
    statsRef.current = resolved; // sync now — see updateTeams
    setGlobalPlayerStats(resolved);
    try {
      await playerStatsApi.setAll(resolved);
      await storage.set(STORAGE_KEYS.GLOBAL_PLAYER_STATS, resolved);
    } catch (e) {
      console.error('[useLeague] stats write failed:', e);
      try { await storage.set(STORAGE_KEYS.GLOBAL_PLAYER_STATS, resolved); } catch (e) { console.warn('[useLeague] could not persist player stats locally:', e?.message || e); }
    }
  }, [STORAGE_KEYS.GLOBAL_PLAYER_STATS]);

  const updateHeadshots = useCallback(async (next) => {
    const resolved = typeof next === 'function' ? next(headshotsRef.current) : next;
    headshotsRef.current = resolved; // sync now — see updateTeams
    setHeadshots(resolved);
    try {
      await headshotsApi.setAll(resolved);
      await storage.set(STORAGE_KEYS.HEADSHOTS, resolved);
    } catch (e) {
      console.error('[useLeague] headshots write failed:', e);
      try { await storage.set(STORAGE_KEYS.HEADSHOTS, resolved); } catch (e) { console.warn('[useLeague] could not persist headshots locally:', e?.message || e); }
    }
  }, [STORAGE_KEYS.HEADSHOTS]);

  const updateRankings = useCallback(async (players) => {
    setAllPlayers(players);
    const timestamp = new Date().toISOString();
    setRankingsLastUpdated(timestamp);
    try {
      await playerRankingsApi.updateAll(players);
      console.log(`Saved ${players.length} players to Firebase`);
      const payload = { players, lastUpdated: timestamp };
      await storage.set(STORAGE_KEYS.PLAYER_RANKINGS, payload);
    } catch (e) {
      console.error('[useLeague] rankings write failed:', e);
      try {
        const payload = { players, lastUpdated: timestamp };
        await storage.set(STORAGE_KEYS.PLAYER_RANKINGS, payload);
        console.log('Saved to localStorage as fallback');
      } catch (localErr) {
        console.error('localStorage save also failed:', localErr);
      }
    }
  }, [STORAGE_KEYS.PLAYER_RANKINGS]);

  return {
    // state
    teams, tournaments, transactions, settings, globalPlayerStats,
    allPlayers, rankingsLastUpdated, headshots, loading, isSyncing,
    saveFailures, retrySaveFailures, dismissSaveFailures,
    loadErrors,
    // raw setters (for bulk import)
    setTeams, setTournaments, setTransactions, setSettings,
    setGlobalPlayerStats, setHeadshots, setAllPlayers, setRankingsLastUpdated,
    // persisted updaters
    updateTeams, updateTeam, updateTournaments, updateTransactions,
    updateSettings, updateGlobalStats, updateHeadshots, updateRankings,
    // refetch
    refetch,
  };
};

// ============================================================================
// useRoster
// Computes a team's effective current roster by replaying approved transactions
// on top of the base roster. Returns a stable memoised array.
//
// Skips:
//   • mulligan — affects a single tournament's lineup, not the long-term
//     roster.
//   • swing_winner — tx.player on these is the manager's owner name (used
//     for "Jensen won the West Coast Swing pot" display), NOT an actual
//     golfer. Replaying it would pollute the roster with the manager's name.
// ============================================================================
export const useRoster = (team, transactions, activeTournamentIndex, tournaments = null) => {
  return useMemo(() => {
    if (!team) return [];

    // Membership, ordering AND hydration come from the canonical helper, so
    // this hook can't drift from AddDropPlayerModal / AdminView /
    // WaiverProcessingPanel — or from the offseason screens, which need the
    // same roster outside of React and would otherwise have hydrated it their
    // own way. Hydration matters as much as membership here: a bare `{ name }`
    // for a player added by transaction has no `limited` and no stars, which
    // is the data-loss bug hydratePlayer exists to prevent.
    return hydratedRoster(team, transactions, {
      tournaments: tournaments || [],
      upToTournamentIndex: activeTournamentIndex >= 0 ? activeTournamentIndex : undefined,
    });
  }, [team, transactions, activeTournamentIndex, tournaments]);
};

// ============================================================================
// useWindowStatus
// Returns live-computed window open/closed status, re-evaluated every minute.
// IMPORTANT: callers must pass `settings` as the second argument or the
// configured waiver/FA cutoffs will be ignored (defaults to Tue 8pm ET).
// ============================================================================
export const useWindowStatus = (tournament, settings) => {
  const compute = useCallback(() => ({
    lineupOpen:       isLineupEditingOpen(tournament),
    tournamentLocked: isTournamentLocked(tournament),
    faOpen:           isFreeAgentWindowOpen(tournament, settings),
    waiverOpen:       isWaiverWindowOpen(tournament, settings),
  }), [tournament, settings]);

  // A minute-resolution ticker is the only thing the effect needs to own. The
  // status itself is DERIVED during render from (compute, tick), so a change
  // to `tournament` or `settings` is reflected in the same render rather than
  // via a setState inside an effect — which produced an extra render pass on
  // every dependency change and tripped react-hooks/set-state-in-effect.
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), 60_000);
    return () => clearInterval(id);
  }, []);

  // `tick` is deliberately a dependency though compute() never reads it: it is
  // what re-runs the computation once a minute as wall-clock time passes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => compute(), [compute, tick]);
};
