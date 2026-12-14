import { log } from './utils/log';
import React, { useState, useEffect, useRef, useMemo, useCallback, Suspense } from 'react';
import { Trophy, Users, DollarSign, Calendar, Settings, MoreHorizontal, Bell, Shield, User, AlertTriangle, Eye, X, Archive, BarChart3 } from 'lucide-react';
import { Capacitor } from '@capacitor/core';

// ── Wave 6/7: ?reset=1 cache flush ────────────────────────────────────────
// Mobile devices can get stuck on stale localStorage data while desktop has
// fresh state from Firebase. Visiting any URL with ?reset=1 (e.g.
// https://sfglgolf.com/?reset=1) clears all SFGL-namespaced localStorage keys
// and reloads. This runs at module-load time so it fires BEFORE any useState
// initializers read from localStorage.
//
// Wave 7 fix: previously this only matched 'sfgl-' prefix keys, but the actual
// data keys in this app use 'fantasy-golf-' as their prefix (only the
// logged-in-user key uses 'sfgl-'). The old filter only signed users out and
// did not reset cache. Now matches both.
if (typeof window !== 'undefined') {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.has('reset')) {
      Object.keys(localStorage)
        .filter(k => k.startsWith('sfgl-') || k.startsWith('fantasy-golf-'))
        .forEach(k => localStorage.removeItem(k));
      log('[?reset=1] Cleared SFGL localStorage');
      // Navigate to the URL without ?reset — replace() also reloads
      window.location.replace(window.location.pathname);
    }
  } catch (e) {
    console.warn('Cache reset failed:', e);
  }
}

import { DialogProvider } from './pages/DialogContext';
import { ErrorBoundary, addGlobalErrorReporters }  from './pages/ErrorBoundary';
import { PullToRefresh }  from './pages/PullToRefresh';
import { LineupLockPill } from './components/LineupLockPill';
import { getCurrentTournamentIndex } from './utils';

// ── Eagerly loaded views (shown on first visit / lightweight) ──────────────
import { StandingsView }  from './pages/StandingsView';
// ResultsView merged into TournamentsView — completed events expand inline
// to show team standings + player breakdowns. The standalone tab is gone.
import { RostersView }    from './pages/RostersView';
import { TournamentsView }  from './pages/TournamentsView';

// ── Lazy-loaded views (heavy, rarely visited on initial load) ──────────────
// AdminView and TransactionsView (and their transitive deps) are deferred
// until the user actually navigates to those tabs. This removes thousands of
// lines of JS from the initial bundle.
const LazyAdminView        = React.lazy(() => import('./pages/AdminView').then(m => ({ default: m.AdminView })));
const LazyTransactionsView = React.lazy(() => import('./pages/TransactionsView').then(m => ({ default: m.TransactionsView })));
const LazySeasonArchiveView = React.lazy(() => import('./pages/SeasonArchiveView').then(m => ({ default: m.SeasonArchiveView })));
const LazyMoneyView = React.lazy(() => import('./pages/MoneyView').then(m => ({ default: m.MoneyView })));
const LazyStatsView = React.lazy(() => import('./pages/StatsView').then(m => ({ default: m.StatsView })));

// Account and Notifications are opened from the More menu and are closed on
// every load until someone opens them. UserSettingsModal is also the app's only
// consumer of firebase/messaging, so importing it eagerly put the FCM SDK and
// its installations dependency on the critical path of a first paint that never
// touches either. Both render null when closed, so they are mounted only while
// open — nothing is deferred that was previously visible.
// The offseason bar is lazy for the same reason the two modals it opens are:
// keepers and the draft are live for a few weeks a year, and the first-load
// budget guard asserts the SET of chunks on the critical path, not just its
// size. Rendered inside a Suspense with a null fallback — there is nothing to
// show while it loads, and nine months out of twelve it renders nothing at all.
const LazyOffseasonBar      = React.lazy(() => import('./components/OffseasonBar').then(m => ({ default: m.OffseasonBar })));
const LazyAccountModal      = React.lazy(() => import('./components/AccountModal').then(m => ({ default: m.AccountModal })));
const LazyUserSettingsModal = React.lazy(() => import('./components/UserSettingsModal').then(m => ({ default: m.UserSettingsModal })));

import { useLeague }       from './hooks';
import { theme, colors, fonts, fontSize, amber, gold, white, black, brass } from './theme.js';
import { STORAGE_KEYS, INITIAL_TEAMS } from './constants';
import { SEASON } from '../api/_league.js';
import { tournamentsApi, playersApi } from './api/firebase';
import { managerActivityApi } from './api/managerActivity';
import { mergeHeadshotEntry, changedHeadshotIds, getPlayerHeadshotUrls } from './utils/headshotUtils';
import AuthGate from './pages/AuthGate';
import { watchAuth, subscribeClaims, teamIdForUid, claimTeam, signOutUser, isGuestUser } from './api/authApi';


// ── Lazy-load fallback spinner ─────────────────────────────────────────────
const LazyFallback = () => (
  <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}>
    <div style={{
      fontSize: fontSize.sm, letterSpacing: 3, textTransform: 'uppercase',
      color: white(0.2), fontWeight: 400,
      fontFamily: "'Raleway', system-ui, sans-serif",
    }}>
      Loading…
    </div>
  </div>
);

// ── Full-screen loading splash ─────────────────────────────────────────────
// Shared by BOTH boot phases: the auth-resolution gate (App) and the league
// data load (FantasyGolfLeague). Rendering one component in both places keeps
// the "SFGL" wordmark in the exact same spot across the transition, so there's
// no visible jump when the app moves from auth check → data load.
const LoadingScreen = () => (
  <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 24, background: colors.pageBg, fontFamily: "'Raleway', system-ui, sans-serif" }}>
    {/* Loading-screen animations live in app-global.css (Wave 1 cleanup) */}
    <div className="sfgl-logo-load" style={{ fontFamily: "'Raleway', system-ui, sans-serif", fontSize: fontSize.xl, fontWeight: 600, letterSpacing: 5, color: white(0.93), userSelect: 'none' }}>SFGL</div>
    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
      <span className="sfgl-dot" />
      <span className="sfgl-dot" />
      <span className="sfgl-dot" />
    </div>
    <div style={{ fontSize: fontSize.sm, letterSpacing: 3, textTransform: 'uppercase', color: white(0.2), fontWeight: 400 }}>Loading {SEASON} League</div>
  </div>
);

// ── Tabs ────────────────────────────────────────────────────────────────────
const TABS = [
  { id: 'standings',    label: 'Standings',    Icon: Trophy     },
  { id: 'rosters',      label: 'Rosters',      Icon: Users      },
  { id: 'transactions', label: 'Transactions', Icon: DollarSign },
  { id: 'tournaments',  label: 'Tournaments',  Icon: Calendar   },
  { id: 'admin',        label: 'Commish',      Icon: Settings   },
];

// Valid tab IDs as a Set — used to validate URL hash values before applying
// them to state (so `#foo` or `#anythingrandom` doesn't crash the app or
// leave it in a no-tab-rendered limbo). Defined at module level so the
// Set isn't recreated on every render.
// Tabs reachable from the More menu rather than from the bottom nav. They are
// valid hash routes all the same — a deep link to #archive, or a reload while
// it is open, must land back on it instead of silently falling through to
// Standings — they just do not get a nav slot.
const EXTRA_TAB_IDS = ['archive', 'stats', 'money'];

const VALID_TAB_IDS = new Set([...TABS.map(t => t.id), ...EXTRA_TAB_IDS]);

// Shared style for rows in the bottom "More" (...) popup menu.
const MORE_MENU_ITEM_STYLE = {
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  width: '100%',
  padding: '11px 14px',
  background: 'transparent',
  border: 'none',
  borderRadius: 7,
  color: white(0.88),
  fontFamily: "'Raleway', system-ui, sans-serif",
  fontSize: fontSize.lg,
  fontWeight: 500,
  letterSpacing: 0.3,
  textAlign: 'left',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

// Split the URL hash into { tab, param }. The grammar is `#<tab>` or
// `#<tab>/<param>` — `#rosters/<teamId>` opens a specific team,
// `#tournaments/<name>` expands a specific event. `tab` is null for an empty or
// unknown hash (so `#foo` can't strand the app in a no-tab limbo); `param` is
// URI-decoded, and '' when absent or malformed.
const parseHash = () => {
  if (typeof window === 'undefined') return { tab: null, param: '' };
  const raw = (window.location.hash || '').replace(/^#/, '').trim();
  const slash = raw.indexOf('/');
  const tabPart = (slash === -1 ? raw : raw.slice(0, slash)).toLowerCase();
  let param = slash === -1 ? '' : raw.slice(slash + 1);
  try { param = decodeURIComponent(param); } catch { param = ''; }
  return { tab: VALID_TAB_IDS.has(tabPart) ? tabPart : null, param };
};

// Just the tab. Existing callers (initial state, hashchange) only need this.
const getTabFromHash = () => parseHash().tab;

// Rewrite the hash WITHOUT adding a history entry. Used to keep `#rosters/<id>`
// in step with the team dropdown: the tab switch already made the entry the
// back button should return to, and a new one per dropdown change would make
// Back crawl through every team looked at. replaceState fires no hashchange.
const replaceHash = (hash) => {
  if (typeof window === 'undefined' || window.location.hash === hash) return;
  history.replaceState(null, '', window.location.pathname + window.location.search + hash);
};

// '#rosters/<teamId>' → the team id, else null. A pushed or shared link lands
// on that team.
const getTeamFromHash = () => {
  const { tab, param } = parseHash();
  return tab === 'rosters' && param ? param : null;
};

// How long a rostered player's headshot lookup is considered fresh. Also the
// tick interval of the self-heal sweep below, and the FIRST step of the
// per-name retry backoff.
const HEADSHOT_RETRY_MS = 60 * 1000;

// Ceiling for that backoff. Some golfers are resolvable by neither source —
// they aren't in any ESPN event index and aren't in the PGA Tour directory —
// and for those the answer is "no" every single time. At a flat 60s retry the
// sweep asked again once a minute for as long as the tab stayed open, forever,
// which is not a self-heal loop so much as a polling loop that never converges.
//
// Backoff doubles per consecutive miss (1m, 2m, 4m, 8m, 16m, then 30m), which
// cuts the steady-state request rate for a permanently-unresolvable roster by
// ~30x while still retrying often enough that a player who becomes resolvable
// mid-session — a new event gets indexed, a transient 5xx clears — is picked up
// within half an hour. There is deliberately no give-up-forever threshold:
// capping is enough to make the cost negligible, and abandoning a name outright
// would reintroduce the "stuck on initials until a full reload" failure the
// sweep exists to prevent.
const HEADSHOT_MAX_RETRY_MS = 30 * 60 * 1000;

// Delay before a name is eligible again, given how many consecutive attempts
// have come back unresolved. 0 misses (never tried, or last try succeeded)
// yields the base window, so a resolved-but-WRONG id can still self-correct at
// the original cadence.
const headshotRetryDelay = (misses = 0) =>
  Math.min(HEADSHOT_RETRY_MS * 2 ** Math.max(0, misses - 1), HEADSHOT_MAX_RETRY_MS);

// ── App shell ───────────────────────────────────────────────────────────────
const FantasyGolfLeague = ({ authUser, isCommissionerClaim, isGuest = false }) => {
  // Initial tab: read the URL hash (#rosters, #admin, etc) on first mount so
  // deep links / page refreshes land on the right tab. Falls back to
  // 'standings' for empty / invalid hashes. Lazy initializer ensures this
  // runs exactly once on mount, not on every render.
  const [activeTab, setActiveTab] = useState(() => getTabFromHash() || 'standings');
  // Bumped on every hashchange so effects that read the hash's param re-run.
  const [, setHashTick] = useState(0);

  // ── URL hash routing ────────────────────────────────────────────────────
  // Two-way sync between activeTab and window.location.hash so the browser
  // back/forward buttons navigate tabs, deep links work, and refresh keeps
  // the user on the same tab.
  //
  //   • activeTab change → write '#tab' to URL (creates a history entry)
  //   • hashchange event → read URL and update state (browser back/forward)
  //
  // Both sides guard against echo loops by checking whether the new value
  // actually differs from the current one before triggering an update.
  //
  // The 'standings' default tab does NOT write a hash to the URL — keeps
  // the homepage URL clean (sfglgolf.com instead of sfglgolf.com/#standings).
  // The hashchange listener still treats empty hash as 'standings'.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    // Only the tab part: `#rosters/<teamId>` is still the rosters tab, and
    // overwriting it with a bare `#rosters` would throw the deep link away.
    const current = (window.location.hash || '').replace(/^#/, '').toLowerCase().split('/')[0];
    if (activeTab === 'standings') {
      // Strip the hash for the default tab — cosmetic, keeps URLs clean.
      // Use pushState so back/forward still navigates between tabs
      // (replaceState would erase history). Skipping the bare-already case.
      if (current && current !== '') {
        history.pushState(null, '', window.location.pathname + window.location.search);
        // pushState doesn't fire hashchange; manually dispatch so any other
        // listeners (none currently, but future-safe) see the navigation.
        // Note: not strictly needed for our own state since activeTab is
        // already 'standings' — included for completeness.
      }
    } else if (current !== activeTab) {
      // Non-default tab — sync URL. This creates a history entry, which is
      // what we want: each tab switch becomes browser back/forward-navigable.
      window.location.hash = activeTab;
    }
  }, [activeTab]);

  // ── Native (Capacitor) status bar ──
  // On the iOS/Android app, use light status-bar icons so the clock and
  // battery stay readable on the navy header. No-op in the browser.
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    import('@capacitor/status-bar')
      .then(({ StatusBar, Style }) => StatusBar.setStyle({ style: Style.Dark }))
      .catch(() => {});
  }, []);

  // Listen for browser back/forward navigation. The hashchange event fires
  // when the URL's hash changes — either from our setActiveTab effect above
  // (echo, guarded by the equality check) or from a user-driven nav action.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handler = () => {
      const deepTeam = getTeamFromHash();
      if (deepTeam) setSelectedTeam(deepTeam);
      const next = getTabFromHash() || 'standings';
      // Only update if it actually differs — prevents an infinite loop with
      // the writer effect above. React would no-op anyway but skipping the
      // call is cleaner.
      setActiveTab(prev => prev === next ? prev : next);
      // The param can change with the tab unchanged (a notification tap or a
      // pasted link while the app is open) — tell the effects below to re-read.
      setHashTick(n => n + 1);
    };
    window.addEventListener('hashchange', handler);
    return () => window.removeEventListener('hashchange', handler);
  }, []);

  // Seeded from '#rosters/<teamId>' so a pushed or shared link lands on that team.
  const [selectedTeam,          setSelectedTeam]          = useState(() => getTeamFromHash());
  const [isCommissioner,        setIsCommissioner]        = useState(false);
  // Active commish mode — the gold edit state. Turned on by opening the Commish
  // tab (see the effect below) and off by the chip in the header; there is no
  // toggle, the two directions are separate actions. Eligibility to enter it is
  // taggedCommissioner, DERIVED below from the ID-token claim so it can never be
  // left stale or spuriously reset by an effect re-run. Do not reintroduce
  // eligibility as imperative state.
  const [loggedInUser,          setLoggedInUser]          = useState(null);
  // Immutable identity of the team the manager authenticated into. Edit
  // permissions key off THIS (team id), never the editable owner string —
  // renaming a manager's login/owner name must never lock them out of their
  // own lineup. Sourced from the session (localStorage 'manager_team_id').
  const [loggedInTeamId,        setLoggedInTeamId]        = useState(null);
  const [claims,                setClaims]                = useState(null); // team_claims map; null = not yet loaded
  const [showUserSettings,      setShowUserSettings]      = useState(false);
  const [showAccount,           setShowAccount]           = useState(false);
  const [showMoreMenu,          setShowMoreMenu]          = useState(false);
  // Commish eligibility comes from the Firebase ID-token claim (see App root /
  // taggedCommissioner). Active commish MODE is isCommissioner, entered by
  // opening the Commish tab.

  // The More menu closes on a tap outside via a transparent backdrop. A pointer
  // has that escape route; a keyboard had none — the menu items are reachable
  // by Tab, but nothing dismissed the menu without activating one of them.
  // Menu keyboard pattern: focus lands on the first item on open, arrows/Home/End
  // move between items, Escape closes and hands focus back to the More button.
  const moreMenuRef = useRef(null);
  const moreButtonRef = useRef(null);
  useEffect(() => {
    if (!showMoreMenu) return;
    const items = () => [...(moreMenuRef.current?.querySelectorAll('[role="menuitem"]') || [])];
    items()[0]?.focus();
    const onKey = (e) => {
      if (e.key === 'Escape') { setShowMoreMenu(false); moreButtonRef.current?.focus(); return; }
      const list = items();
      if (!list.length) return;
      const i = list.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length].focus(); }
      else if (e.key === 'Home') { e.preventDefault(); list[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); list[list.length - 1].focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [showMoreMenu]);

  const league = useLeague(STORAGE_KEYS);

  const {
    teams, tournaments, transactions, settings, globalPlayerStats,
    allPlayers, rankingsLastUpdated, headshots, loading, isSyncing,
    saveFailures, retrySaveFailures, dismissSaveFailures,
    loadErrors, // Wave 7: surfaces Firebase failures to the UI
    setTournaments, setAllPlayers,
    updateTeams, updateTeam, updateTournaments, updateTransactions, updateSettings,
    updateGlobalStats, updateHeadshots,
    refetch, // Wave 7: lets PullToRefresh do a real refetch instead of window.location.reload()
  } = league;

  // Guard against useLeague returning null/undefined when Firebase load fails
  const safeTeams        = Array.isArray(teams)        ? teams        : [];
  const safeTournaments  = Array.isArray(tournaments)  ? tournaments  : [];
  // The event the lock countdown is about: the one in play, else the one this
  // calendar week points at (same fallback chain the Rosters tab uses).
  const lockPillTournament = safeTournaments.find(t => t.playing)
    || safeTournaments[getCurrentTournamentIndex(safeTournaments)]
    || null;
  const safeTransactions = Array.isArray(transactions) ? transactions : [];
  // Memoized so the identity only changes when `headshots` does — the
  // self-heal sweep below keys a ref-sync effect off it.
  const safeHeadshots    = useMemo(
    () => (headshots && typeof headshots === 'object' ? headshots : {}),
    [headshots]
  );

  const resolvedTeams     = safeTeams.length > 0 ? safeTeams : INITIAL_TEAMS;

  // Whether the logged-in manager is *allowed* to enter commish mode. Derived
  // from the current team list + loggedInTeamId so it's always accurate: it
  // recomputes when teams finish loading (fixing the "team not found on first
  // paint" race) and can't be wiped by a stale session-restore re-run. Active
  // commish MODE (isCommissioner) remains separate state, entered by opening
  // the Commish tab.
  // Eligibility to enter commish mode comes from the Firebase ID-token custom
  // claim (stamped once via the Admin SDK), not a client-writable team flag.
  const taggedCommissioner = isCommissionerClaim;

  // Opening the Commish tab IS how commish mode turns on — there is no separate
  // switch. Kept as an effect rather than living only in the More-menu handler
  // so every route into the tab agrees: the menu item, a #admin deep link on
  // cold start, and the hashchange listener all land here. Without it, a commish
  // who bookmarked #admin would get an empty tab (the panel is gated on
  // isCommissioner) and no way to turn the mode on.
  useEffect(() => {
    if (activeTab === 'admin' && taggedCommissioner) setIsCommissioner(true);
  }, [activeTab, taggedCommissioner]);

  const currentTournament = safeTournaments.find(t => t.playing);

  // ── Google Fonts is now loaded statically from index.html (Wave 1 cleanup) ──
  // Loading-screen styles + body font are in app-global.css.

  // ── Production error reporting ────────────────────────────────────────────
  // Wires window-level error + unhandledrejection listeners to POST sanitized
  // reports to /api/log-error. The reporter is rate-limited (5/session, 60s
  // dedupe) so a render-loop error can't spam the commish's inbox. React
  // errors are already covered by the ErrorBoundary in the JSX below — this
  // effect catches the async/event-handler errors React can't see.
  useEffect(() => {
    return addGlobalErrorReporters();
  }, []);

  // ── Clear the home-screen badge when the app is visible ───────────────────
  // The service worker calls navigator.setAppBadge() when a background push
  // arrives, which shows a red dot on the installed PWA's home-screen icon
  // (iOS 16.4+ for Add-to-Home-Screen installs; Android Chrome). Once the
  // user has the app open, the dot should clear — they're already here, the
  // "unread" state is moot.
  //
  // Cleared in two places:
  //   1. On mount  — covers fresh app opens (cold start from icon tap).
  //   2. On visibilitychange → 'visible' — covers tab-switch returns where
  //      the React tree was never unmounted (still resident from earlier).
  //
  // Feature-detected with the 'in' check because the Badging API isn't
  // implemented on every browser/version. Best-effort: a clear failure
  // shouldn't break anything else.
  useEffect(() => {
    if (typeof navigator === 'undefined') return;
    const clearBadge = () => {
      if ('clearAppBadge' in navigator) {
        navigator.clearAppBadge().catch(() => {});
      }
    };
    const onVisChange = () => {
      if (document.visibilityState === 'visible') clearBadge();
    };
    clearBadge(); // initial mount — clear whatever the SW had set
    document.addEventListener('visibilitychange', onVisChange);
    return () => document.removeEventListener('visibilitychange', onVisChange);
  }, []);

  // ── Identity from Firebase Auth + team claims ──────────────────────────────
  // The signed-in user's UID maps to a team via the team_claims collection.
  // loggedInTeamId is the immutable edit-permission key (uid -> team); it is
  // never derived from the editable owner string, so a rename can't lock anyone
  // out of their own lineup.
  // Guests cannot read team_claims (it carries managers' emails — see
  // firestore.rules) and own no team anyway, so they skip the subscription and
  // start from an empty map. Everyone else gets an error state with a retry if
  // the listener fails, instead of an endless splash screen.
  const [claimsError, setClaimsError] = useState(false);
  const [claimsAttempt, setClaimsAttempt] = useState(0);
  useEffect(() => {
    if (isGuest) { setClaims({}); return undefined; }
    setClaimsError(false);
    return subscribeClaims(setClaims, () => setClaimsError(true));
  }, [isGuest, claimsAttempt]);

  useEffect(() => {
    if (claims === null) return;                       // wait for first snapshot
    const teamId = teamIdForUid(authUser?.uid, claims);
    setLoggedInTeamId(teamId);
    const team = teamId ? resolvedTeams.find(t => t.id === teamId) : null;
    setLoggedInUser(team ? (team.owner || team.name) : null);
  }, [authUser, claims, resolvedTeams]);

  // ── Deep links: #rosters/<teamId> and #tournaments/<name> ────────────────
  // Hash → team is handled by the hashchange listener and the selectedTeam
  // initialiser above; this is the other direction, plus the event link.
  // team → hash, so the URL of whatever is on screen can be shared.
  useEffect(() => {
    if (activeTab !== 'rosters' || !selectedTeam) return;
    replaceHash(`#rosters/${encodeURIComponent(selectedTeam)}`);
  }, [activeTab, selectedTeam]);

  // Event deep link: read at render, applied by TournamentsView; written back
  // from its expand/collapse so the URL tracks what is open.
  const tournamentFocus = activeTab === 'tournaments' ? parseHash().param : '';
  const onTournamentFocusChange = useCallback((name) => {
    replaceHash(name ? `#tournaments/${encodeURIComponent(name)}` : '#tournaments');
  }, []);

  // Manager Activity heartbeat — record a login once, when the team resolves.
  const loginRecordedRef = useRef(false);
  useEffect(() => {
    if (loggedInTeamId && !loginRecordedRef.current) {
      loginRecordedRef.current = true;
      managerActivityApi.recordLogin(loggedInTeamId);
    }
  }, [loggedInTeamId]);

  // ── Tournament recovery, once, after the initial load ────────────────────
  //
  // This was two effects racing each other into the same state. One refetched
  // /tournaments when the array came back empty; the other merged archived
  // results into tournaments that had none. They shared no ordering beyond a
  // `tournaments.length` dependency — the merge bailed while the array was
  // empty and re-ran when the refetch happened to fill it — so the sequence
  // that made them work was implicit, and a Wave 6 hotfix comment records it
  // going wrong exactly once already (the merge latched on an empty array and
  // never re-ran, leaving every team on $0 for the session).
  //
  // One effect, one latch, and the two steps in the order they depend on.
  //
  // It also used to read /tournament_results as a second step, filling result
  // gaps from an archive that nothing had written to since
  // tournamentResultsApi.save lost its last caller. Results live on the
  // tournament document itself (/tournaments/{name}.results), written by both
  // the client and the cron.
  //
  // scripts/audit-tournament-results.mjs was written to answer whether the
  // archive still held anything the canonical collection did not. Run against
  // production it reported CLEAN — 0 archive-only, 0 disagreeing, 0 orphaned,
  // and in fact 0 documents at all for the season — so the read, the API and
  // the collection are gone. Results now have exactly one home.
  const [recoveryDone, setRecoveryDone] = useState(false);
  useEffect(() => {
    if (loading || recoveryDone) return;
    let cancelled = false;

    (async () => {
      try {

        // Step 1 — the array is empty after the full cascade (Firebase →
        // sfgl_data → localStorage). Try the canonical collection once more.
        //
        // fromServer: this is the recovery path — the normal load already came
        // back with nothing, so asking the device's Firestore cache again would
        // just return the same nothing.
        if (tournaments.length === 0) {
          log('[App] tournaments empty after load — recovering from Firebase');
          const remote = await tournamentsApi.getAll({ fromServer: true });
          if (cancelled) return;
          if (remote?.length > 0) {
            log(`[App] recovered ${remote.length} tournaments from Firebase`);
            setTournaments(remote);
          } else {
            console.warn('[App] Firebase tournaments fetch returned empty — data may be missing');
          }
        }
      } catch (e) {
        console.warn('[App] tournament recovery skipped:', e?.message || e);
      } finally {
        if (!cancelled) setRecoveryDone(true);
      }
    })();

    return () => { cancelled = true; };
  }, [loading, tournaments.length, recoveryDone]); // eslint-disable-line react-hooks/exhaustive-deps


  // ── Auto-fetch headshots for all rostered players ────────────────────────
  // Runs whenever the roster set changes. Calls /api/headshots with every
  // rostered player name (subject to a 60s TTL to dedupe rapid renders).
  // The returned ESPN IDs get merged into the headshots map.
  //
  // Wave 8 (post Adam-Scott bug): previously used a permanent Set to dedupe,
  // which meant ANY single transient failure (ESPN 5xx, network blip, name
  // not yet indexed) blocked that player from being retried until full page
  // reload. Replaced with a Map of name→timestamp with a 60-second TTL.
  //
  // Wave 9 (post Alex-Fitzpatrick bug): the filter was also skipping players
  // who had a CACHED value, which prevented stale wrong mappings (like
  // Matt Fitzpatrick's ID being incorrectly cached for Alex) from ever
  // being corrected. Now every rostered player is subject to the TTL
  // refresh — cached, miscached, and uncached all get re-fetched after
  // the TTL expires.
  //
  // The same fix is now applied to the last remaining veto: names in the
  // static PGA_TOUR_IDS map were ALSO skipped here, on the stated assumption
  // that hard-coded values are "never wrong". They were wrong — every one of
  // them. That map held PGA TOUR player IDs, but headshotUtils builds ESPN
  // CDN URLs (a different ID namespace), so all 134 entries 404'd to the
  // initials-avatar fallback AND were excluded from the lookup that would
  // have given them a working ESPN ID. Scheffler, McIlroy and 132 others were
  // permanently stuck on initials. The map is gone; nothing vetoes the fetch
  // now, so every rostered player resolves through /api/headshots and is
  // persisted to /players/{name}.espn_id.
  const fetchAttemptsRef = useRef(new Map()); // name → timestamp of last attempt

  // ── Publish sticky-header height as --sfgl-header-h ──────────────────
  // Lets sticky descendants (e.g. the RostersView lineup card) pin flush
  // beneath the header even as it grows/shrinks (long tournament names wrap).
  const headerRef = useRef(null);
  useEffect(() => {
    const el = headerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const publish = () => {
      document.documentElement.style.setProperty('--sfgl-header-h', `${el.offsetHeight}px`);
    };
    publish();
    const ro = new ResizeObserver(publish);
    ro.observe(el);
    return () => ro.disconnect();
  }, [loading]);

  // ── Publish bottom-nav height as --sfgl-nav-h ────────────────────────
  // The main content pads its bottom by this so the fixed nav never covers the
  // last rows of a view. It has to be measured rather than hard-coded: the
  // commish row adds a strip to the nav, and the safe-area inset adds more on a
  // notched phone, so the one number that used to live in app-global.css was
  // wrong for at least one of those states no matter what it said.
  const navRef = useRef(null);
  useEffect(() => {
    const el = navRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const publish = () => {
      document.documentElement.style.setProperty('--sfgl-nav-h', `${el.offsetHeight}px`);
    };
    publish();
    const ro = new ResizeObserver(publish);
    ro.observe(el);
    return () => ro.disconnect();
  }, [loading]);

  // Live mirror of the headshots map, so callbacks can read the current map
  // without taking it as a dependency (which would re-create them on every
  // headshot merge). Declared here because resolveHeadshots below reads it too.
  const headshotsMapRef = useRef(safeHeadshots);
  useEffect(() => { headshotsMapRef.current = safeHeadshots; }, [safeHeadshots]);

  // Resolve a batch of names through /api/headshots and merge + persist the
  // ids. Shared by both triggers below; the per-name TTL stamp lives in
  // fetchAttemptsRef, so two triggers can never double-request the same name.
  const resolveHeadshots = useCallback((names) => {
    // Skip names still inside their retry window. That window widens with each
    // consecutive miss (see headshotRetryDelay), so a name nothing can resolve
    // backs off instead of being asked about once a minute forever. CACHED
    // entries sit at the base window so wrong mappings can still self-heal.
    const now = Date.now();
    const toFetch = names.filter(n => {
      const prev = fetchAttemptsRef.current.get(n);
      if (!prev) return true;
      return (now - prev.at) >= headshotRetryDelay(prev.misses);
    });
    if (!toFetch.length) return;

    // Stamp attempt time BEFORE the fetch so a quick second roster change
    // doesn't trigger a duplicate in-flight request for the same names. Miss
    // counts carry over untouched until the response tells us the outcome.
    toFetch.forEach(n => {
      const prev = fetchAttemptsRef.current.get(n);
      fetchAttemptsRef.current.set(n, { at: now, misses: prev?.misses ?? 0 });
    });

    // Record the outcome for every name in this batch: resolved clears the
    // backoff, anything else advances it. Runs on empty results and on network
    // failure too — a name we asked about and got nothing back for is a miss
    // regardless of which layer produced the nothing, and an endpoint that is
    // down deserves backoff every bit as much as an unknown golfer does.
    const recordOutcome = (resolvedNames) => {
      const resolved = new Set(resolvedNames);
      toFetch.forEach(n => {
        const prev = fetchAttemptsRef.current.get(n);
        fetchAttemptsRef.current.set(n, {
          at: prev?.at ?? now,
          misses: resolved.has(n) ? 0 : (prev?.misses ?? 0) + 1,
        });
      });
    };

    const encoded = toFetch.map(n => encodeURIComponent(n)).join(',');
    fetch(`/api/headshots?names=${encoded}`)
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        recordOutcome(Object.keys(data?.results || {}));
        if (data?.results && Object.keys(data.results).length > 0) {
          // CRITICAL: merge into headshots map — this OVERWRITES any stale
          // wrong values with the freshly-fetched correct ID. The
          // strict-matching in /api/headshots ensures we never overwrite
          // with a wrong relative's ID; if the player can't be uniquely
          // identified, they're absent from results (preserving any
          // existing value, but at least not making it worse).
          // Merge PER NAME. A response carrying only an `espn` id must not
          // clobber a stored `url` pin or an already-known `pga` id — losing a
          // source would silently drop that player back to an initials avatar.
          updateHeadshots(prev => {
            const next = { ...(prev || {}) };
            Object.entries(data.results).forEach(([name, entry]) => {
              next[name] = mergeHeadshotEntry(next[name], entry);
            });
            return next;
          });
          const found = Object.keys(data.results).length;
          const notFound = toFetch.length - found;
          if (notFound > 0) {
            // Report the SHORTEST delay any unresolved name in this batch is
            // now sitting on, so the message describes when something will
            // actually happen next rather than a fixed number that stopped
            // being true after the first miss.
            const nextMs = Math.min(...toFetch
              .filter(n => !(n in data.results))
              .map(n => headshotRetryDelay(fetchAttemptsRef.current.get(n)?.misses)));
            log(`✓ Auto-fetched ${found} headshot IDs, ${notFound} not found (next retry in ${Math.round(nextMs / 1000)}s)`);
          } else {
            log(`✓ Auto-fetched ${found} headshot IDs`);
          }
          // Persist to player documents for future loads — but ONLY the ids
          // that actually changed (see changedHeadshotIds). Trigger 1 re-runs
          // over the whole roster on every launch, so writing back every result
          // meant rewriting ~75 player docs per launch with the values they
          // already held.
          //
          // Guests skip the write entirely. This is the only Firestore write an
          // ordinary session makes without the user asking for it, and
          // firestore.rules denies it for anonymous users — so for a guest it
          // is a permission-denied on every launch, swallowed by the .catch()
          // and visible only as red console noise for whoever is testing. The
          // headshots themselves still resolve and render; only the write-back
          // to /players is skipped.
          const toSave = isGuest ? [] : changedHeadshotIds(headshotsMapRef.current, data.results);
          if (toSave.length) playersApi.upsertMany(toSave).catch(() => {});
        }
      })
      .catch(() => recordOutcome([]));
  }, [updateHeadshots, isGuest]);

  const rosteredNames = useMemo(() => [...new Set(
    resolvedTeams.flatMap(t => (t.roster || []).map(p => p.name))
  )].filter(Boolean), [resolvedTeams]);

  // Trigger 1 — the roster set changed (or the app just loaded): re-resolve
  // EVERY rostered player, so a stale or wrong id can correct itself.
  useEffect(() => {
    if (loading) return;
    if (!rosteredNames.length) return;
    resolveHeadshots(rosteredNames);
  }, [loading, rosteredNames, resolveHeadshots]);

  // Trigger 2 — self-heal, and the reason the console message above has always
  // promised a retry that never actually happened.
  //
  // Trigger 1 is keyed on the roster set, so it does not re-run on a timer.
  // Anything that emptied the map AFTER it ran therefore stuck for the rest of
  // the session: a player with no candidate URL had no path back to a photo
  // short of a full reload. (That is precisely how the Tier-2 headshot load in
  // useLeague used to blank every avatar on a warm open — see the comment
  // there.) This pass re-resolves ONLY the rostered players that currently
  // have no candidate URL at all.
  //
  // The tick stays at HEADSHOT_RETRY_MS; the per-name backoff in
  // resolveHeadshots decides whether a tick actually issues a request. So the
  // sweep goes quiet when everyone resolves (nothing unresolved to sweep) AND
  // when nobody can be resolved (every candidate is inside its widening retry
  // window) — the second case is the one that used to poll forever. Note the
  // whole unresolved set goes out as ONE batched request, so the cost of a
  // firing tick is a single call no matter how many players are missing.
  //
  // headshotsMapRef is declared above, next to resolveHeadshots, which reads it
  // too.
  useEffect(() => {
    if (loading) return;
    if (!rosteredNames.length) return;
    const sweep = () => {
      const unresolved = rosteredNames.filter(
        n => getPlayerHeadshotUrls(n, headshotsMapRef.current).length === 0
      );
      if (unresolved.length) resolveHeadshots(unresolved);
    };
    const id = setInterval(sweep, HEADSHOT_RETRY_MS);
    return () => clearInterval(id);
  }, [loading, rosteredNames, resolveHeadshots]);


  // ── Wave 7: surface Firebase load failures to user via toast ──────────────
  // ── Stale-data banner ──────────────────────────────────────────────────────
  // Silently falling back to localStorage is the root cause of the May 2026
  // mobile-vs-desktop divergence: one device could sit on week-old teams and
  // transactions, rendered exactly like live data, for as long as the user
  // never happened to reload. useLeague already tracked which collections
  // failed — it just went to console.warn, where no manager will ever see it.
  //
  // A toast is the wrong shape for this: it auto-dismisses after four seconds
  // while the condition it describes lasts until the next successful load. The
  // banner stays until the data is actually fresh, and carries the fix (Retry)
  // rather than assuming the user knows about pull-to-refresh.
  //
  // Only the collections a manager can see are worth interrupting for; a failed
  // 'rankings' or 'headshots' read degrades quietly and on purpose.
  const staleCollections = useMemo(() => {
    const userVisible = ['teams', 'tournaments', 'transactions', 'settings'];
    return (loadErrors || []).filter(f => userVisible.includes(f));
  }, [loadErrors]);

  const [staleDismissed, setStaleDismissed] = useState(false);
  // A dismissal covers the failure the user dismissed, not every future one —
  // clear it as soon as the data comes back so the NEXT outage is announced.
  useEffect(() => { if (staleCollections.length === 0) setStaleDismissed(false); }, [staleCollections]);

  const [retrying, setRetrying] = useState(false);

  // A new deploy has taken over this page. The service worker serves the shell
  // cache-first and skipWaiting()s, so an open tab keeps running the OLD bundle
  // against whatever schema the new deploy writes until something reloads it.
  // controllerchange is the signal; the guard on an existing controller skips
  // the very first install, where nothing is stale.
  const [updateReady, setUpdateReady] = useState(false);
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return undefined;
    if (!navigator.serviceWorker.controller) return undefined;
    const onChange = () => setUpdateReady(true);
    navigator.serviceWorker.addEventListener('controllerchange', onChange);
    return () => navigator.serviceWorker.removeEventListener('controllerchange', onChange);
  }, []);
  const retryLoad = useCallback(async () => {
    setRetrying(true);
    try { await refetch(); } finally { setRetrying(false); }
  }, [refetch]);

  const showStaleBanner = !loading && !staleDismissed && staleCollections.length > 0;


  // ── Manager login ──────────────────────────────────────────────────────────
// (login modal removed — sign-in is the gate, handled at the App root)

  // ── Leave commish mode ─────────────────────────────────────────────────────
  // Dropping the Commish tab is part of leaving, not a side effect: the panel is
  // gated on the mode, so staying put would leave an empty tab on screen. It
  // also has to happen in this same batch — the effect that turns the mode ON is
  // keyed on activeTab, so exiting while activeTab is still 'admin' would leave
  // the two disagreeing until the next navigation.
  const exitCommishMode = () => {
    setIsCommissioner(false);
    setActiveTab(prev => (prev === 'admin' ? 'standings' : prev));
  };

  // ── Logout ─────────────────────────────────────────────────────────────────
  const handleLogout = async () => {
    await signOutUser();
    setLoggedInUser(null);
    setLoggedInTeamId(null);
    setIsCommissioner(false);
    // taggedCommissioner derives to false automatically once loggedInTeamId is null.
    setShowUserSettings(false);
    setShowAccount(false);
    // The Commish tab renders nothing once commish mode is gone, so send the
    // now-signed-out user back to a safe public tab.
    setActiveTab(prev => (prev === 'admin' ? 'standings' : prev));
  };

  if (claims === null && claimsError) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, padding: 24, textAlign: 'center', background: colors.pageBg, fontFamily: fonts.sans }}>
        <div style={{ fontSize: fontSize.xl, fontWeight: 600, letterSpacing: 5, color: white(0.93) }}>SFGL</div>
        <div style={{ fontSize: fontSize.md, color: colors.textSecondary, maxWidth: 320, lineHeight: 1.5 }}>
          Couldn’t load your account. Check your connection and try again.
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <button onClick={() => setClaimsAttempt(n => n + 1)} style={{ ...theme.btnSecondary, padding: '10px 18px' }}>Try again</button>
          <button onClick={handleLogout} style={{ ...theme.btnSecondary, padding: '10px 18px' }}>Sign out</button>
        </div>
      </div>
    );
  }

  if (loading || claims === null) {
    return <LoadingScreen />;
  }

  // Signed in but no team yet (and not the commissioner): self-claim a team.
  //
  // A guest is deliberately exempt. They have a real uid and no team, which is
  // exactly the shape this branch catches — but the claim screen would offer a
  // reviewer or a closed-track tester the chance to take a real manager's
  // unclaimed team, and firestore.rules denies the write anyway, so all they
  // would get is a dead end with an error on it. Guests fall through to the
  // app with loggedInTeamId null, which is the read-only state.
  if (!loggedInTeamId && !isCommissionerClaim && !isGuest) {
    return (
      <AuthGate
        mode="claim"
        teams={resolvedTeams}
        claims={claims}
        userLabel={authUser?.email || authUser?.displayName || ''}
        onClaim={(teamId) => claimTeam(teamId, authUser.uid, authUser.email, authUser.displayName)}
        onSignOut={signOutUser}
      />
    );
  }

  return (
    <>
    <PullToRefresh onRefresh={refetch}>
    <div style={{ minHeight: '100vh', color: '#fff', background: colors.pageBg, fontFamily: "'Raleway', system-ui, sans-serif", fontVariantNumeric: 'tabular-nums lining-nums' }}>

      {/* ── Sticky shell: header + banner + nav ──
          Background tints gold when commish mode is active — a full-header
          signal that complements the gold name button on the right side. */}
      <div ref={headerRef} style={{
        position: 'sticky', top: 0, zIndex: 50,
        paddingTop: 'env(safe-area-inset-top)',
        background: isCommissioner ? colors.shellBgCommish : colors.shellBg,
        backdropFilter: 'blur(12px)',
        borderBottom: isCommissioner
          ? `1px solid ${gold(0.55)}`
          : `1px solid ${brass(0.15)}`,
        transition: 'background 0.25s, border-color 0.25s',
      }}>

        {/* ── Header: SFGL wordmark over the current tournament, centered ── */}
        <header>
          <div style={{ maxWidth: 720, margin: "0 auto", padding: "16px 16px 16px", position: 'relative' }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>

              {/* SFGL wordmark — the centered anchor */}
              <span style={{ fontFamily: "'Raleway', system-ui, sans-serif", fontSize: fontSize.xl, fontWeight: 600, letterSpacing: 5, color: white(0.93), whiteSpace: 'nowrap', userSelect: 'none' }}>SFGL</span>

              {/* Current tournament — centered beneath the wordmark; wraps centered for long names */}
              {currentTournament && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontSize: fontSize.md, fontWeight: 400, letterSpacing: 1, color: colors.textGold, fontFamily: "'Raleway', system-ui, sans-serif", lineHeight: 1.3, textAlign: 'center', maxWidth: '100%', minWidth: 0 }}>
                  <span style={{ flexShrink: 0 }}>⛳</span>
                  <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{currentTournament.name}</span>
                </div>
              )}
            </div>

            {/* Sync indicator — absolutely placed so it never nudges the centered stack */}
            {isSyncing && (
              <span style={{ position: 'absolute', top: 16, right: 16, fontSize: fontSize.sm, color: white(0.25), letterSpacing: 1 }} className="sfgl-text-pulse">
                Saving…
              </span>
            )}
          </div>
        </header>

        {/* ── Guest banner ──
            The only thing on screen that says a guest session is a guest
            session: with no team there is no Account sheet, no owner name in
            the header and no edit affordance anywhere, so without this the app
            just looks oddly inert. It also carries the way back out — signing
            out is otherwise reachable only from the Account sheet, which needs
            a team. Sits inside the sticky shell so it stays true while
            scrolling, same as the stale-data banner below it. */}
        {isGuest && (
          <div
            role="status"
            style={{
              display: 'flex', alignItems: 'center', gap: 10,
              maxWidth: 720, margin: '0 auto', padding: '8px 16px 10px',
              fontFamily: fonts.sans, fontSize: fontSize.base,
              color: white(0.6),
            }}
          >
            <Eye style={{ width: 15, height: 15, flexShrink: 0 }} />
            <span style={{ flex: 1, minWidth: 0, lineHeight: 1.35 }}>
              Guest preview — read only.
            </span>
            <button
              onClick={handleLogout}
              style={{
                flexShrink: 0, padding: '8px 12px', minHeight: 36, borderRadius: 4,
                background: white(0.06), border: `1px solid ${white(0.18)}`,
                color: white(0.75), fontFamily: fonts.sans, fontSize: fontSize.caption,
                letterSpacing: 0.4, textTransform: 'uppercase', cursor: 'pointer',
              }}
            >
              Sign in
            </button>
          </div>
        )}

        {/* ── Lineup lock countdown ── on every tab, for a manager who owns a team. */}
        {!isGuest && loggedInTeamId && (
          <LineupLockPill
            tournament={lockPillTournament}
            team={resolvedTeams.find(t => t.id === loggedInTeamId)}
            lineupSize={settings?.lineupSize ?? 5}
            onOpen={() => { setSelectedTeam(loggedInTeamId); setActiveTab('rosters'); }}
          />
        )}

        {/* ── Update banner ── a newer version of the app is live; tap to load it. */}
        {updateReady && (
          <div
            role="status"
            aria-live="polite"
            style={{
              display: 'flex', alignItems: 'center', gap: 10,
              maxWidth: 720, margin: '0 auto', padding: '8px 16px 10px',
              fontFamily: fonts.sans, fontSize: fontSize.base,
              color: white(0.75),
            }}
          >
            <span style={{ flex: 1, minWidth: 0, lineHeight: 1.35 }}>
              A new version of SFGL is available.
            </span>
            <button
              onClick={() => window.location.reload()}
              style={{
                flexShrink: 0, padding: '8px 12px', minHeight: 36, borderRadius: 4,
                background: white(0.06), border: `1px solid ${white(0.18)}`,
                color: white(0.85), fontFamily: fonts.sans, fontSize: fontSize.caption,
                letterSpacing: 0.4, textTransform: 'uppercase', cursor: 'pointer',
              }}
            >
              Reload
            </button>
          </div>
        )}

        {/* ── Stale-data banner ──
            Lives inside the sticky shell so it travels with the header instead
            of scrolling away — the warning has to stay true for as long as the
            data under it is stale. aria-live so a screen reader hears it appear
            without the focus being stolen mid-task. */}
        {showStaleBanner && (
          <div
            role="status"
            aria-live="polite"
            style={{
              display: 'flex', alignItems: 'center', gap: 10,
              maxWidth: 720, margin: '0 auto', padding: '8px 16px 10px',
              fontFamily: fonts.sans, fontSize: fontSize.base,
              color: colors.warning,
            }}
          >
            <AlertTriangle style={{ width: 15, height: 15, flexShrink: 0 }} />
            <span style={{ flex: 1, minWidth: 0, lineHeight: 1.35 }}>
              Couldn’t reach the league database — showing your last saved data.
            </span>
            <button
              onClick={retryLoad}
              disabled={retrying}
              style={{
                flexShrink: 0, padding: '8px 12px', minHeight: 36, borderRadius: 4,
                background: amber(0.12), border: `1px solid ${amber(0.4)}`,
                color: colors.warning, fontFamily: fonts.sans, fontSize: fontSize.caption,
                letterSpacing: 0.4, textTransform: 'uppercase',
                cursor: retrying ? 'default' : 'pointer', opacity: retrying ? 0.5 : 1,
              }}
            >
              {retrying ? 'Retrying…' : 'Retry'}
            </button>
            <button
              onClick={() => setStaleDismissed(true)}
              aria-label="Dismiss"
              style={{
                flexShrink: 0, background: 'none', border: 'none', padding: 11, margin: -9,
                color: colors.textMuted, cursor: 'pointer',
                display: 'flex', alignItems: 'center',
              }}
            >
              <X style={{ width: 14, height: 14 }} />
            </button>
          </div>
        )}

        {/* ── Save-failure banner ──
            Local state is updated optimistically before every Firestore write,
            so a rejected write (rules denial, expired token, no signal) would
            otherwise leave the screen claiming a save that never happened.
            role="alert" because this is the one banner that means "your last
            action did not stick"; it persists until a retry succeeds or the
            user dismisses it. */}
        {Object.keys(saveFailures || {}).length > 0 && (
          <div
            role="alert"
            style={{
              display: 'flex', alignItems: 'center', gap: 10,
              maxWidth: 720, margin: '0 auto', padding: '8px 16px 10px',
              fontFamily: fonts.sans, fontSize: fontSize.base,
              color: colors.danger,
            }}
          >
            <AlertTriangle style={{ width: 15, height: 15, flexShrink: 0 }} />
            <span style={{ flex: 1, minWidth: 0, lineHeight: 1.35 }}>
              Your last change to {Object.keys(saveFailures).join(', ')} didn’t save.
            </span>
            <button
              onClick={retrySaveFailures}
              style={{
                flexShrink: 0, padding: '8px 12px', minHeight: 36, borderRadius: 4,
                background: colors.dangerBg, border: `1px solid ${colors.dangerBorder}`,
                color: colors.danger, fontFamily: fonts.sans, fontSize: fontSize.caption,
                letterSpacing: 0.4, textTransform: 'uppercase', cursor: 'pointer',
              }}
            >
              Retry
            </button>
            <button
              onClick={dismissSaveFailures}
              aria-label="Dismiss save error"
              style={{
                flexShrink: 0, background: 'none', border: 'none', padding: 11,
                margin: -9, color: colors.textMuted, cursor: 'pointer',
                display: 'flex', alignItems: 'center',
              }}
            >
              <X style={{ width: 14, height: 14 }} />
            </button>
          </div>
        )}

        {/* Nav moved to fixed bottom bar (see below the <main> element). */}
      </div>{/* end sticky shell */}

      {/* ── Main content ── */}
      <main className="sfgl-main-content" style={{ maxWidth: 1100, margin: "0 auto", paddingTop: 16, paddingLeft: 16, paddingRight: 16 }}>

        {/* Keepers and the draft, on every tab. A manager who opens the app on
            Standings in November still has to find out that the draft has
            started, so this cannot live inside one tab's view.

            Its OWN boundary, outside the tab one below. Two reasons, and the
            first is the one that matters: rendered bare, a crash in here had no
            boundary at all — it unmounted the whole tree to a blank page, and
            because React render errors never reach window.onerror it sent no
            report either. That is the opposite of what the newest code in the
            app should do. Second, a boundary of its own means a broken draft
            sheet degrades to the line below instead of taking the tab's
            content down with it.

            The boundary sits OUTSIDE the Suspense so it also catches a failed
            lazy load — which after a deploy is the stale-chunk case, and
            componentDidCatch silently reloads for that rather than reporting
            it. No `key`: there is nothing to reset it on, and Try Again is the
            way back. */}
        {!isGuest && (
          <ErrorBoundary
            tabName="offseason"
            fallback={({ retry }) => (
              <div style={{
                display: 'flex', alignItems: 'center', gap: 10,
                padding: '10px 14px', marginBottom: 12, borderRadius: 6,
                background: colors.dangerBg,
                border: `1px solid ${colors.dangerBorder}`,
              }}>
                <span style={{ flex: 1, fontFamily: fonts.sans, fontSize: fontSize.sm, color: colors.textSecondary }}>
                  The keeper and draft panel failed to load. The rest of the app is fine.
                </span>
                <button onClick={retry} style={{ ...theme.btnSecondary, padding: '5px 12px', flexShrink: 0 }}>
                  Try again
                </button>
              </div>
            )}
          >
            <Suspense fallback={null}>
              <LazyOffseasonBar
                teams={resolvedTeams}
                transactions={safeTransactions}
                tournaments={safeTournaments}
                allPlayers={allPlayers}
                loggedInTeamId={loggedInTeamId}
                isCommissioner={isCommissioner}
                updateTeam={updateTeam}
              />
            </Suspense>
          </ErrorBoundary>
        )}

        <ErrorBoundary key={activeTab} tabName={activeTab}>
          {activeTab === 'standings' && (
            <StandingsView teams={resolvedTeams} tournaments={safeTournaments} transactions={safeTransactions} onSelectTeam={(id) => { setSelectedTeam(id); setActiveTab('rosters'); }} />
          )}
          {activeTab === 'rosters' && (
            <RostersView
              teams={resolvedTeams}
              selectedTeam={selectedTeam}
              setSelectedTeam={setSelectedTeam}
              updateTeams={updateTeams}
              tournaments={safeTournaments}
              allPlayers={allPlayers}
              transactions={safeTransactions}
              setTransactions={updateTransactions}
              settings={settings}
              loggedInUser={loggedInUser}
              loggedInTeamId={loggedInTeamId}
              isCommissioner={isCommissioner}
              globalPlayerStats={globalPlayerStats}
              headshots={safeHeadshots}
              updateHeadshots={updateHeadshots}
            />
          )}
          {activeTab === 'transactions' && (
            <Suspense fallback={<LazyFallback />}>
              <LazyTransactionsView
                transactions={safeTransactions}
                tournaments={safeTournaments}
                teams={resolvedTeams}
                allPlayers={allPlayers}
                setTransactions={updateTransactions}
                updateTeams={updateTeams}
                setTournaments={updateTournaments}
                isCommissioner={isCommissioner}
                settings={settings}
                loggedInUser={loggedInUser}
              />
            </Suspense>
          )}
          {activeTab === 'tournaments' && (
            <TournamentsView
              tournaments={safeTournaments}
              isCommissioner={isCommissioner}
              setTournaments={updateTournaments}
              teams={resolvedTeams}
              transactions={safeTransactions}
              focusTournament={tournamentFocus}
              onFocusChange={onTournamentFocusChange}
            />
          )}
          {activeTab === 'archive' && (
            <Suspense fallback={<LazyFallback />}>
              <LazySeasonArchiveView />
            </Suspense>
          )}
          {activeTab === 'stats' && (
            <Suspense fallback={<LazyFallback />}>
              <LazyStatsView />
            </Suspense>
          )}
          {activeTab === 'money' && (
            <Suspense fallback={<LazyFallback />}>
              <LazyMoneyView
                teams={resolvedTeams}
                tournaments={safeTournaments}
                transactions={safeTransactions}
                settings={settings}
                setSettings={updateSettings}
                isCommissioner={isCommissioner}
                loggedInTeamId={loggedInTeamId}
              />
            </Suspense>
          )}
          {activeTab === 'admin' && isCommissioner && (
            <Suspense fallback={<LazyFallback />}>
              <LazyAdminView
                settings={settings}
                setSettings={updateSettings}
                teams={resolvedTeams}
                updateTeams={updateTeams}
                tournaments={safeTournaments}
                setTournaments={updateTournaments}
                transactions={safeTransactions}
                setTransactions={updateTransactions}
                allPlayers={allPlayers}
                setAllPlayers={setAllPlayers}
                globalPlayerStats={globalPlayerStats}
                setGlobalPlayerStats={updateGlobalStats}
                setHeadshots={updateHeadshots}
                rankingsLastUpdated={rankingsLastUpdated}
                loggedInUser={loggedInUser}
              />
            </Suspense>
          )}
        </ErrorBoundary>
      </main>
    </div>{/* end scrollable app shell */}
    </PullToRefresh>

      {/* ── Bottom Navigation (fixed) ──
          Mobile-first: nav lives at the bottom of the viewport. A small
          paddingBottom (8px base + safe-area-inset) keeps tap targets well
          clear of the iOS home indicator / Siri activation zone, which on
          iPhone X+ extends ~34px up from the screen edge.

          NOTE: this <nav> (and the modals below) MUST stay OUTSIDE
          <PullToRefresh>. PullToRefresh wraps its children in a div that
          carries a `transform` (and transform transition) for the pull
          gesture. On iOS Safari that wrapper becomes the containing block
          for any descendant `position: fixed`, which re-anchors the nav to
          the scrolling content instead of the viewport — making it "float"
          mid-page. Keeping it a sibling of PullToRefresh guarantees it stays
          pinned to the true viewport bottom. */}
      <nav
        ref={navRef}
        aria-label="Main"
        style={{
          position: 'fixed',
          bottom: 0,
          left: 0,
          right: 0,
          zIndex: 50,
          // Mirrors the sticky header: tints gold while commish mode is active
          // so the top banner and bottom bar read as one framed commish state.
          background: isCommissioner ? colors.shellBgCommish : colors.shellBg,
          backdropFilter: 'blur(12px)',
          WebkitBackdropFilter: 'blur(12px)',
          borderTop: isCommissioner
            ? `1px solid ${gold(0.55)}`
            : `1px solid ${brass(0.15)}`,
          // The commish row carries its own top padding and sits flush against
          // the nav's top border; without dropping this, a 6px strip of plain
          // nav background would show above it and read as a seam.
          paddingTop: isCommissioner ? 0 : 6,
          paddingBottom: 'calc(8px + env(safe-area-inset-bottom))',
          transition: 'background 0.25s, border-color 0.25s',
        }}
      >
        {/* ── Commish row ──
            The way out of commish mode, and the only place the mode is named in
            words — the gold tint on the header and nav says *something* is on
            without saying what. A full-bleed strip rather than a badge tucked
            into a corner: it sits directly above the tabs, where a thumb already
            is, and the whole row is the target. */}
        {isCommissioner && (
          <button
            onClick={exitCommishMode}
            aria-label="Exit commish mode"
            style={{
              display: 'block',
              width: '100%',
              padding: '5px 0',
              marginBottom: 6,
              border: 'none',
              borderBottom: `1px solid ${gold(0.3)}`,
              background: gold(0.14),
              color: colors.textGold,
              fontFamily: fonts.sans,
              fontSize: fontSize.xs,
              fontWeight: 700,
              letterSpacing: 0.8,
              textTransform: 'uppercase',
              lineHeight: 1,
              cursor: 'pointer',
            }}
          >
            {/* Inner width matches the tab row's so the label and the "Exit"
                land over the same gutters the tabs use. */}
            <span style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              maxWidth: 600, margin: '0 auto', padding: '0 12px',
            }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                <Shield style={{ width: 11, height: 11, flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  Commish mode
                </span>
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 3, flexShrink: 0, opacity: 0.85 }}>
                <span>Exit</span>
                <X style={{ width: 11, height: 11 }} />
              </span>
            </span>
          </button>
        )}

        <div
          style={{
            maxWidth: 600,
            margin: '0 auto',
            padding: '0 4px',
            display: 'flex',
            gap: 0,
            position: 'relative',
          }}
        >
          {/* Admin is intentionally excluded from the bottom nav — the commish
              panel is reached via More > Admin, which is also what turns commish
              mode on. 'admin' stays in TABS so it remains a valid
              activeTab/#hash route. */}
          {TABS.filter(tab => tab.id !== 'admin' && !tab.hidden).map(tab => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                className="sfgl-tab"
                onClick={() => setActiveTab(tab.id)}
                aria-current={isActive ? 'page' : undefined}
                style={{
                  flex: 1,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 3,
                  // Active state is colour-only — the active tab turns bright
                  // bold white; the commish (admin) tab turns gold when active.
                  // No border, no background fill, no layout shift.
                  border: 'none',
                  padding: '6px 4px 8px',
                  minHeight: 48,
                  background: 'transparent',
                  borderRadius: 6,
                  color: isActive
                    ? (tab.id === 'admin' ? colors.textGold : white(0.98))
                    : white(0.55),
                  cursor: 'pointer',
                  transition: 'color 0.18s',
                }}
              >
                <tab.Icon style={{ width: 20, height: 20 }} />
                <span style={{
                  fontFamily: "'Raleway', system-ui, sans-serif",
                  fontSize: fontSize.xs,
                  fontWeight: isActive ? 700 : 500,
                  letterSpacing: 0.5,
                  whiteSpace: 'nowrap',
                }}>{tab.label}</span>
              </button>
            );
          })}
            <button
              className="sfgl-tab"
              onClick={() => setShowMoreMenu(v => !v)}
              ref={moreButtonRef}
              aria-haspopup="menu"
              aria-expanded={showMoreMenu}
              aria-label="More options"
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 3,
                border: 'none',
                padding: '6px 4px 8px',
                minHeight: 48,
                background: 'transparent',
                borderRadius: 6,
                color: (showMoreMenu || activeTab === 'archive' || activeTab === 'stats' || activeTab === 'money') ? white(0.98) : white(0.55),
                cursor: 'pointer',
                transition: 'color 0.18s',
              }}
            >
              <MoreHorizontal style={{ width: 20, height: 20 }} />
              <span style={{
                fontFamily: "'Raleway', system-ui, sans-serif",
                fontSize: fontSize.xs,
                fontWeight: 500,
                letterSpacing: 0.5,
                whiteSpace: 'nowrap',
              }}>More</span>
            </button>
        </div>
      </nav>

      {/* More / overflow menu (opened from the "..." nav tab) */}
      {showMoreMenu && (
        <>
          <div
            onClick={() => setShowMoreMenu(false)}
            style={{ position: 'fixed', inset: 0, zIndex: 55, background: 'transparent' }}
            aria-hidden="true"
          />
          <div
            ref={moreMenuRef}
            role="menu"
            style={{
              position: 'fixed',
              bottom: 'calc(var(--sfgl-nav-h, 76px) + 6px)',
              right: 'max(8px, calc((100vw - 600px) / 2 + 8px))',
              zIndex: 60,
              minWidth: 210,
              background: colors.shellBg,
              backdropFilter: 'blur(12px)',
              WebkitBackdropFilter: 'blur(12px)',
              border: `1px solid ${brass(0.22)}`,
              borderRadius: 10,
              boxShadow: `0 8px 28px ${black(0.45)}`,
              overflow: 'hidden',
              padding: 4,
            }}
          >
            {loggedInUser && (
            <button
              role="menuitem"
              onClick={() => { setShowMoreMenu(false); setShowAccount(true); }}
              style={MORE_MENU_ITEM_STYLE}
            >
              <User style={{ width: 18, height: 18, opacity: 0.85 }} />
              <span>Account</span>
            </button>
            )}

            {/* Guests own no team, so every other item in here is hidden and the
                menu would open empty — a dead popup is the last thing to hand
                someone who was asked to tap around the app. Account is not an
                option for them either: it edits a team they do not have, and
                its provider-linking would silently upgrade the anonymous
                account into a permanent one. Leaving is the only thing a guest
                can do here, so that is what it offers. */}
            {isGuest && (
            <button
              role="menuitem"
              onClick={() => { setShowMoreMenu(false); handleLogout(); }}
              style={MORE_MENU_ITEM_STYLE}
            >
              <User style={{ width: 18, height: 18, opacity: 0.85 }} />
              <span>Sign in with an account</span>
            </button>
            )}

            {loggedInUser && (
            <button
              role="menuitem"
              onClick={() => { setShowMoreMenu(false); setShowUserSettings(true); }}
              style={MORE_MENU_ITEM_STYLE}
            >
              <Bell style={{ width: 18, height: 18, opacity: 0.85 }} />
              <span>Notifications</span>
            </button>
            )}

            {/* Season archive — finished seasons, read-only. Open to guests as
                well as managers: it is history, it writes nothing, and looking
                around is the whole point of a guest login. */}
            <button
              role="menuitem"
              onClick={() => { setShowMoreMenu(false); setActiveTab('archive'); }}
              style={{ ...MORE_MENU_ITEM_STYLE, color: activeTab === 'archive' ? colors.textGold : MORE_MENU_ITEM_STYLE.color }}
            >
              <Archive style={{ width: 18, height: 18, opacity: 0.85 }} />
              <span>Season archive</span>
            </button>

            {/* League history — champions, manager records, any season since
                2013. Read-only, like the archive, so open to guests too. */}
            <button
              role="menuitem"
              onClick={() => { setShowMoreMenu(false); setActiveTab('stats'); }}
              style={{ ...MORE_MENU_ITEM_STYLE, color: activeTab === 'stats' ? colors.textGold : MORE_MENU_ITEM_STYLE.color }}
            >
              <BarChart3 style={{ width: 18, height: 18, opacity: 0.85 }} />
              <span>League history</span>
            </button>

            {/* Money — buy-in, swing and season winnings, and the side-bet
                board. Read-only for guests; the commish edits in place. */}
            <button
              role="menuitem"
              onClick={() => { setShowMoreMenu(false); setActiveTab('money'); }}
              style={{ ...MORE_MENU_ITEM_STYLE, color: activeTab === 'money' ? colors.textGold : MORE_MENU_ITEM_STYLE.color }}
            >
              <DollarSign style={{ width: 18, height: 18, opacity: 0.85 }} />
              <span>Money</span>
            </button>

            {/* Admin — the commish panel, and the only way into commish mode.
                Opening the tab turns the gold edit mode on (the effect near
                taggedCommissioner does the work; this handler sets it here too
                so the panel paints on the first frame instead of flashing the
                commish-gated blank). There is deliberately no switch beside it —
                the way back out is the Commish chip in the header. */}
            {taggedCommissioner && (
              <button
                role="menuitem"
                onClick={() => {
                  setShowMoreMenu(false);
                  setIsCommissioner(true);
                  setActiveTab('admin');
                }}
                style={{ ...MORE_MENU_ITEM_STYLE, color: activeTab === 'admin' ? colors.textGold : MORE_MENU_ITEM_STYLE.color }}
              >
                <Shield style={{ width: 18, height: 18, opacity: 0.85 }} />
                <span>Commish</span>
              </button>
            )}
          </div>
        </>
      )}

      {/* ── Account sheet ──
          Opened from More > Account. Tapping the user's name in the header used
          to flip commish mode instead; that behaviour is gone entirely — commish
          mode now turns on by opening the Commish tab. */}
      {showAccount && (
        <Suspense fallback={null}>
          <LazyAccountModal
            isOpen
            onClose={() => setShowAccount(false)}
            onLogout={handleLogout}
            loggedInUser={loggedInUser}
            loggedInTeamId={loggedInTeamId}
            teams={resolvedTeams}
          />
        </Suspense>
      )}

      {/* Notifications only. The commish switch that used to live here is gone
          entirely and sign-out moved to AccountModal; the six props that fed
          them were still being passed long after. */}
      {showUserSettings && (
        <Suspense fallback={null}>
          <LazyUserSettingsModal
            isOpen
            onClose={() => setShowUserSettings(false)}
            loggedInUser={loggedInUser}
            loggedInTeamId={loggedInTeamId}
            teams={resolvedTeams}
            updateTeams={updateTeams}
          />
        </Suspense>
      )}
    </>
  );
};

// ── Root with providers + auth gate ─────────────────────────────────────────
// The auth check sits ABOVE the data app so useLeague never attaches Firestore
// listeners while signed out (which would hit permission-denied once the rules
// require auth). Signed out → login screen; signed in → the league.
const App = () => {
  const [auth, setAuth] = useState({ status: 'loading', user: null, isCommissioner: false });

  useEffect(() => watchAuth(({ user, isCommissioner }) => {
    setAuth({ status: 'ready', user, isCommissioner });
  }), []);

  if (auth.status === 'loading') {
    return <LoadingScreen />;
  }

  if (!auth.user) {
    return (
      <DialogProvider>
        <AuthGate mode="login" />
      </DialogProvider>
    );
  }

  return (
    <DialogProvider>
      <FantasyGolfLeague
        authUser={auth.user}
        isCommissionerClaim={auth.isCommissioner}
        isGuest={isGuestUser(auth.user)}
      />
    </DialogProvider>
  );
};

export default App;
