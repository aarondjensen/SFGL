# SFGL

A fantasy golf league app, installable as a PWA and shipped to iOS and Android
through Capacitor. Managers draft rosters, set a lineup each tournament
week (five starters by default, plus an optional backup — both configurable in
Season Settings), claim free agents and waivers, and are scored on their
starters' PGA Tour earnings across three seasonal "swings".

---

## The one thing to understand first

**There are two deploy targets and they cannot import from each other.**

| | ships to | can import |
|---|---|---|
| `src/` | the Vite browser bundle | `src/`, `api/` |
| `api/` | Vercel serverless functions | `api/` only |

Vercel uploads `api/` and nothing else, so a function that imports from `src/`
crashes at runtime. Vite, meanwhile, happily bundles `api/` into the browser
build. That asymmetry makes **`api/` the only directory both sides can reach**,
which is why the shared logic lives there:

| module | holds |
|---|---|
| `api/_league.js` | `SEASON`, the swing definitions, the ET wall clock, waiver-cutoff maths, transaction→team matching |
| `api/_rules.js` | bonuses, segment resolution, fees, the swing pot, effective-roster replay, the swing award |
| `api/_playerNames.js` | name identity — `nameKey`, `NameSet`, `NameMap`, `namesMatch` |
| `api/_draft.js` | keeper eligibility and stars, the reverse-standings snake, pick trades, the season rollover |
| `api/_constants.js` | shared server constants |

Files prefixed with `_` are not routable by Vercel, so they are modules rather
than endpoints. `src/utils/sharedHelpers.js` re-exports most of the above, so
view code has one place to import from.

**If you find yourself copying a constant or a rule between the client and the
cron, it belongs in `api/`.** Every duplicated pair in this codebase's history
drifted, and each drift produced a bug where the browser and the server
disagreed about the same league.

---

## Running it

```bash
npm install
cp .env.example .env.local     # then fill it in — see .env.example for where each value comes from
npm run dev                    # Vite dev server, http://localhost:5173
```

`npm run dev` does **not** serve `api/`. Requests to `/api/*` are proxied to
`localhost:3000`, so to exercise the serverless functions locally run
`vercel dev` instead. Without it, the tee-time, live-score, headshot and push
paths fail; everything backed by Firestore still works.

| script | does |
|---|---|
| `npm run dev` | Vite dev server |
| `npm run build` | production build to `dist/` |
| `npm run preview` | serve the built bundle |
| `npm run lint` | ESLint across the repo |
| `npm run analyze` | build + open a treemap of the bundle at `dist/stats.html` |

### Tests

Plain Node scripts, no runner, no config. Each is self-contained and prints its
own results:

```bash
npm run build && npm test      # npm test = scripts/run-tests.mjs: runs every test-*.mjs, prints a summary
```

`npm run smoke` boots the built bundle in headless Chromium (skips if Playwright isn't installed).

CI (`.github/workflows/ci.yml`) runs lint, a warning-free build and `npm test` on every push.

`scripts/test-bundle-budget.mjs` reads `dist/`, so run `npm run build` first.

Two scripts talk to production and need Firebase Admin credentials — either
`FIREBASE_SERVICE_ACCOUNT` (the JSON blob Vercel already holds for `/api/cron`)
or the three fields separately. They read `.env.local` (and `.env.production`,
`.env`) from the repo root themselves, so the simplest setup is:

```bash
vercel env pull .env.local
node scripts/backfill-transaction-teamid.mjs
```

A real environment variable always wins over the file, so CI is unaffected. To
set one for a single shell instead:

```powershell
# PowerShell — -Raw matters, or you get an array of lines rather than one string
$env:FIREBASE_SERVICE_ACCOUNT = Get-Content service-account.json -Raw
```
```bash
# bash / zsh
export FIREBASE_SERVICE_ACCOUNT="$(cat service-account.json)"
```

`audit-tournament-results.mjs` is read-only. `backfill-transaction-teamid.mjs`
is a dry run unless given `--apply`.

Several of these are **consistency guards** rather than unit tests — they read
the source and fail when two places that must agree stop agreeing (the colour
palette, the font scale, the stale-data collection lists, the set of chunks on
the first-load critical path). If one fails, the fix is usually to make the
sources agree again, not to update the expectation.

---

## Layout

```
src/
  App.jsx              shell: tabs, header, nav, boot sequence, modals
  main.tsx             entry — root render, service worker, foreground push
  hooks/index.js       useLeague — ALL league state, the load cascade, every write path
  api/
    _init.js           Firebase app + Firestore + Auth + App Check (used by authApi, cronApi)
    firebase.js        every Firestore read/write, per collection
    authApi.js         sign-in, team claiming, the commissioner claim
    pushNotifications.js  FCM subscription + foreground handler (lazy-loaded)
    pushSend.js        three fetch() calls to /api/push — no Firebase, so cheap to import
  pages/               one file per tab, plus the modals and DialogContext
  components/          BottomSheet (the one modal shell), TeamName, AccountModal, …
  utils/               client-only helpers; sharedHelpers.js re-exports api/_rules
  theme.js             the palette, the type scale, and shared style objects
api/                   serverless functions + the shared modules above
scripts/               test and audit scripts
android/, ios/         Capacitor native projects
firestore.rules        the security model — READ THE HEADER BEFORE DEPLOYING
```

### The offseason

Between seasons the app grows two screens, both driven by `draft_state/{season}`
and `draft_picks/{season}-{overall}`:

- **Keeper tagging** — each manager tags one limited and one unlimited keeper
  on their own team document (`team.keepers`). A limited player may be kept
  three seasons, which is what the star badges count; an unlimited player
  tagged into the limited slot is promoted and collects a retroactive star for
  his unlimited season, so he arrives on two.
- **The draft** — reverse final standings, snaking every round, with the first
  two rounds producing limited players. Picks are tradeable, so a slot's owner
  and the team it originally belonged to are two different fields.

The board is never stored. `resolveDraftOrder` rebuilds the snake and re-applies
the trades from the state document on every read, so the commissioner's panel,
the draft screen and the rollover are one computation rather than three copies.
Commissioner tooling lives in Commish → Season Rollover, which is an ordered
checklist ending in the roster rewrite.

**The rollover destroys the season it closes, so it archives it first.** It has
to: transactions are deleted (`buildEffectiveRoster` would otherwise replay last
season's add/drops onto the new rosters), the schedule import deletes every
tournament doc not in the new set along with its results, and rosters are
replaced in place. `seasonArchiveApi` copies the standings, rosters, schedule
and transactions into `sfgl_data`, split across one document per collection
because a season outgrows the 1 MiB document cap sooner than it looks. **More →
Season Archive** is the only thing that reads it back, and it is the only route
to a finished season — archived standings render through the real
`StandingsView`, so they look exactly as they did live.

### Data flow

`useLeague` is the single owner of league state. Nothing else reads Firestore
for the collections it manages.

Loading is two-tier so first paint is not held hostage by the heavy
collections:

- **Tier 1 (awaited)** — teams, tournaments, transactions, settings, player
  registry. The splash lifts when these resolve.
- **Tier 2 (background)** — player stats, headshots, the ~600-player rankings.
  These stream in after the app is interactive.

Each collection cascades **Firestore → `sfgl_data` → localStorage**, and
localStorage is also seeded synchronously at startup so a returning visitor
paints immediately and revalidates behind the paint. Once the initial load
settles, `onSnapshot` subscriptions keep teams, transactions, tournaments and
settings live.

When a collection fails to load, `loadErrors` records it and the app shows a
stale-data banner with a retry. That list means "currently stale" — a
subscription delivering a snapshot retires its own entry.

---

## Server endpoints

| route | does |
|---|---|
| `/api/field` | this week's field, player IDs, tee times and odds in one scrape (CDN-cached — do not add a cache-buster) |
| `/api/live` | live leaderboard scoring |
| `/api/headshots` | ESPN athlete IDs for player names |
| `/api/owgr` | OWGR world rankings |
| `/api/pga-results` | official earnings from PGA Tour past-results pages |
| `/api/pga-schedule` | the full season schedule |
| `/api/push` | server-side FCM sender |
| `/api/log-error` | emails sanitized client crash reports |
| `/api/cron` | everything scheduled or commissioner-triggered (below) |

`/api/cron` dispatches on `?action=`. Two classes of caller, two credentials:

- **Scheduler actions** — `waivers`, `process-results`, `owgr-rankings`,
  `lineup-reminder`, `lead-watch`, `field-check`. Pinged by cron-job.org with
  `Authorization: Bearer $CRON_SECRET`. They **fail closed**: with no
  `CRON_SECRET` configured the endpoint returns 503 rather than running
  unauthenticated.
- **Commissioner actions** — `notify-results`, `pgat-stats`,
  `sync-cron-schedule`, `resync-legacy-tournaments`, `name-audit`. Invoked from
  the commish panel with a Firebase ID token carrying `commissioner: true`.
  `CRON_SECRET` is also accepted so curl-based runbooks keep working — which
  makes that secret equivalent to full commissioner access.

`stamp-commissioner`, which writes the custom claim itself, takes `CRON_SECRET`
only — the action that grants commissioner status is not gated on already being
a commissioner.

---

## Things that will bite you

**Player names are not strings.** The same golfer appears as "Nico Echavarria"
and "Nicolas Echavarria" across OWGR, PGA Tour, ESPN and the rosters. Use
`NameSet` / `NameMap` / `namesMatch` from `api/_playerNames.js`, which compare
equivalence classes. `nameKey` (aliased as `normalizeNordic`) answers "are these
the same string, modulo formatting" — **not** "are these the same golfer". Using
a bare key comparison for field membership, tee times, odds, scores or earnings
is a bug, and has been several times.

**`start_date` on a tournament is an ordering field, not a date.**
`_ensureStartDates` in `src/api/firebase.js` back-fills missing values with a
synthetic weekly series anchored at 2025-01-06 purely to keep the schedule in
order. The real date comes from `resolveTournamentStart` in `src/utils/index.js`,
which tries the parsed date first and only falls back to the ordering field.
Never `orderBy('start_date')` in a query either — Firestore silently drops
documents missing the ordered field, which once made the whole collection read
as empty.

**The rollover runs against `NEXT_SEASON`, not `SEASON`.** Keepers are tagged
and the draft is held in the gap before `SEASON` moves — the closing season's
results, swing awards and fee reconciliation are all still keyed to it, and it
is a build-time constant that `vite.config.ts` substitutes into `index.html`.
Bumping it is the last step of the Season Rollover checklist, not the first.

**Time is Eastern.** Waiver windows, lineup locks and free-agency windows are
all ET. Use `getETNow` / `getETClock` from `api/_league.js`; never
`new Date()` against a local clock, and never `new Date(isoDateString)` for a
date-only value — that is UTC midnight, which is the previous day everywhere
west of Greenwich.

**Modals must portal.** `PullToRefresh` wraps the app in a transform, which
becomes the containing block for any descendant `position: fixed`. Use
`BottomSheet` — it portals to `document.body`, traps focus, locks scroll, and is
the only modal shell.

**A transaction's team is `teamId`, not `team`.** `team` holds the display
name, which managers can edit. `txBelongsToTeam` prefers the id and falls back
to the name for legacy rows.

**Colours and font sizes come from `theme.js`.** Raw `rgba(...)` literals and
raw pixel font sizes are caught by `scripts/test-theme-palette.mjs`.

**`src/api/_init.js` is the only place Firebase is initialized.** It exports
`app`, `db` and `auth`, and it is what sets up App Check. `firebase.js` imports
`db` from it and re-exports it, so importing either gets you the same instance
with App Check already configured — ES modules evaluate their imports first.
Never call `initializeApp` or reach for `getApps()[0]` anywhere else; both
patterns existed here, and both made App Check's presence depend on module
evaluation order.

---

## Native builds

```bash
npm run build
npx cap sync
npx cap open ios       # or: npx cap open android
```

Push on native goes through `@capacitor-firebase/messaging` rather than web
push — no service worker, no VAPID. iOS additionally needs the Push
Notifications and Background Modes capabilities and an APNs key uploaded to
Firebase.

---

### Guest login (app-store review and testers)

The login screen carries a **Continue as guest** link under Google and Apple.
It signs in ANONYMOUSLY, which exists so Play/App Store reviewers and
closed-track testers can get in without handing over a personal account and
without owning a team. Tell a reviewer exactly that: *no credentials — open the
app and tap "Continue as guest".*

A guest is read-only, and it is `firestore.rules` that makes it so, not the UI:
reads key on `signedIn()`, writes key on `isMember()` (signed in, not
anonymous). `scripts/test-guest-mode.mjs` fails if a write grant ever falls back
to bare `signedIn()`. In the app they land straight on Standings with no team —
the claim screen is skipped on purpose, since offering a tester a real
manager's unclaimed team ends in a denied write — and a banner in the header
says so and offers a way back to a real sign-in.

**Two manual steps, or the button just errors:**

1. Firebase console → Authentication → Sign-in method → enable **Anonymous**.
2. Paste the updated `firestore.rules` (see the Security note below — nothing
   deploys it automatically). Until then a guest can *write*, which is the
   thing worth not shipping.

---

## Security

- Commissioner authority is a **custom claim** on the Firebase ID token,
  stamped server-side by `api/cron.js`. It is never a client-writable field.
- `firestore.rules` is checked in, but **it is a reconstruction of the intended
  model, not an export of what is deployed**. There is no `firebase.json` here,
  so nothing deploys it automatically. Read its header before touching
  production, and run
  `node scripts/backfill-transaction-teamid.mjs` first — the transaction
  ownership rules key on `teamId`, and rows predating that column need it
  filled in. The script is a dry run unless given `--apply`.
- Service-account JSON must never be committed; `.gitignore` covers the usual
  filenames.
- Guest sessions are anonymous Firebase users. They read everything a manager
  reads and write nothing — `isMember()` in `firestore.rules` is the enforcement,
  and `ownsTeam()` starts from it, so no ownership-gated write can be reached by
  one.
- `VITE_*` values are inlined into the browser bundle and are public by design.
  Firestore rules and App Check are what protect the data.


---

## Operations

**Scheduler health.** `/api/cron` is pinged by cron-job.org, which lives outside
this repo. Every scheduler action (`waivers`, `process-results`, `owgr-rankings`,
`lineup-reminder`, `lead-watch`, `field-check`) stamps `sfgl_data/cron_status`
with when it last ran and how it ended. **Commish → Data Sync → Scheduler
status** shows it. "never run" or a stale timestamp means the schedule is dead.
Also turn on failure e-mails in cron-job.org itself.

**Waiver runs are single-flight.** `waivers` takes a short lock
(`sfgl_data/waiver_run_lock`), so an overlapping retry returns `in_progress`
instead of double-sending e-mails and pushes.

**Backups (not automated here).** The in-app `sfgl_data` copies are not an
independent backup. Schedule a Firestore export, e.g.:

```bash
gcloud firestore export gs://<bucket>/sfgl-$(date +%F) --project <project-id>
```

**Deploy gate.** CI runs in parallel with Vercel's production deploy and does
not block it, and the native apps live-load the site. To get a real gate: in
Vercel, enable preview deployments for branches and set the GitHub check `CI`
as required before merging; keep a rollback in mind (Vercel → Deployments →
Promote a previous build).

**Rules.** `firebase.json` points at `firestore.rules`; publish with
`firebase deploy --only firestore:rules` after diffing the console copy.
