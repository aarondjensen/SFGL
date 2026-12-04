// api/_registry.js — the durable player-attribute index, shared by the browser
// and the cron.
//
// This used to exist twice: buildPlayerAttributeIndex/hydratePlayer in
// src/utils/sharedHelpers.js and an inline copy inside cron.js's waiver
// processor, whose comment said it "mirrors" the client's. That is the exact
// pattern CLAUDE.md prohibits, so the one implementation lives here, in api/,
// which both deploy targets can import. Pure functions only — no Firebase, no
// DOM — so it is safe in either bundle.

// A player's SFGL identity (limited/unlimited/stars/yearsOfService) and career
// tallies must survive a drop → re-add. League rule: a limited player can never
// come back unlimited, and their data must be preserved.
//
// Sources, lowest precedence first: the persisted registry, current roster
// entries, and tournament results snapshots (which record `limited` for anyone
// who ever started). Merge rule: once limited, ALWAYS limited; numeric tallies
// take the max so a stale zero can never wipe a real value.
export const buildPlayerAttributeIndex = (teams = [], tournaments = [], registry = {}) => {
  const idx = {};
  const upsert = (name, attrs = {}) => {
    if (!name) return;
    const cur = idx[name] || {};
    const limited = !!(cur.limited || attrs.limited);
    idx[name] = {
      ...cur,
      ...attrs,
      limited,
      unlimited: limited ? false : !!(attrs.unlimited ?? cur.unlimited),
      stars:           Math.max(cur.stars ?? 0, attrs.stars ?? 0),
      yearsOfService:  Math.max(cur.yearsOfService ?? 0, attrs.yearsOfService ?? 0),
      starts:          Math.max(cur.starts ?? 0, attrs.starts ?? 0),
      eventsPlayed:    Math.max(cur.eventsPlayed ?? 0, attrs.eventsPlayed ?? 0),
      cutsMade:        Math.max(cur.cutsMade ?? 0, attrs.cutsMade ?? 0),
      pgaTourEarnings: Math.max(cur.pgaTourEarnings ?? 0, attrs.pgaTourEarnings ?? 0),
      sfglEarnings:    Math.max(cur.sfglEarnings ?? 0, attrs.sfglEarnings ?? 0),
      headshot: attrs.headshot || cur.headshot || '',
    };
  };
  Object.entries(registry || {}).forEach(([name, a]) => upsert(name, a));
  (teams || []).forEach(t => (t.roster || []).forEach(p => upsert(p.name, p)));
  (tournaments || []).forEach(t => {
    const teamsRes = t?.results?.teams;
    if (!teamsRes) return;
    Object.values(teamsRes).forEach(tr =>
      (tr.players || []).forEach(pl => upsert(pl.name || pl, { limited: !!pl.limited })));
  });
  return idx;
};

// A complete roster entry for `name`, hydrated from the index. Genuinely new
// players get safe unlimited defaults.
export const hydratePlayer = (name, attrIndex = {}, headshot = '') => {
  const a = attrIndex[name] || {};
  const limited = !!a.limited;
  return {
    name,
    limited,
    unlimited: limited ? false : !!a.unlimited,
    stars:           a.stars ?? 0,
    yearsOfService:  a.yearsOfService ?? 1,
    starts:          a.starts ?? 0,
    eventsPlayed:    a.eventsPlayed ?? 0,
    cutsMade:        a.cutsMade ?? 0,
    pgaTourEarnings: a.pgaTourEarnings ?? 0,
    sfglEarnings:    a.sfglEarnings ?? 0,
    headshot: headshot || a.headshot || '',
  };
};
