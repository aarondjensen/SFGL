// api/_roundLeaders.js — reconcile the two sources of round leaders. Shared `_` file (not a route):
// used by api/pga-results.js and api/_golfData.js.
import { namesMatch } from './_playerNames.js';

/**
 * Merge the two sources of round leaders, one round at a time.
 *
 * `json` is what pgatour.com's own page data names as the leader — editorial,
 * authoritative about WHO, and routinely a single name even when a round was
 * tied. `html` is computed from the score table by equality on the cumulative
 * total, so it gets ties right by construction but depends on a scrape that
 * can break.
 *
 * The rule is deliberately timid: the score-derived set is used only when it
 * CONTAINS everyone the JSON already named. Then the two agree about who led
 * and the scores are merely supplying the co-leaders the JSON dropped, which
 * is the case worth fixing. If the sources name different players, the JSON is
 * kept — a disagreement means one of them is wrong, and paying both would turn
 * a scraping fault into a bonus somebody did not earn.
 *
 * Names are compared with namesMatch, never ===: the two sources are two
 * different renderings of the same page and spell Nordic and hyphenated names
 * differently, and a string compare would read every such round as a
 * disagreement and silently decline to recover its ties.
 */
export const reconcileRoundLeaders = (json, html) => {
  const out = {};
  for (const round of ['round1', 'round2', 'round3']) {
    const j = (json?.[round] || []).filter(Boolean);
    const h = (html?.[round] || []).filter(Boolean);
    if (!h.length) { out[round] = j; continue; }
    if (!j.length) { out[round] = h; continue; }
    const jsonIsSubset = j.every(n => h.some(m => namesMatch(m, n)));
    out[round] = jsonIsSubset ? h : j;
  }
  return out;
};
