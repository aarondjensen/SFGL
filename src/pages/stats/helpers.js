// src/pages/stats/helpers.js — formatting, text styles and the loading hook the
// Stats tabs share (components live in shared.jsx; kept apart so fast refresh works).
import { useState, useEffect, useRef } from 'react';
import { colors, fonts, fontSize } from '../../theme.js';

export const money = (n) => {
  const v = Number(n) || 0;
  if (v >= 1_000_000) return '$' + (v / 1_000_000).toFixed(2) + 'M';
  if (v >= 1_000)     return '$' + Math.round(v / 1_000) + 'k';
  return '$' + Math.round(v);
};

export const cell = { fontFamily: fonts.sans, fontSize: fontSize.sm, color: colors.textSecondary };
export const muted = { fontFamily: fonts.sans, fontSize: fontSize.xs, color: colors.textMuted };

/**
 * Load something keyed by `key` (null = nothing wanted yet).
 *
 * Loading is DERIVED — "a key is wanted and nothing has landed for it" — rather
 * than set synchronously inside the effect, which the lint rules forbid and which
 * would flash stale data for one render when the key changes. Results carry the
 * key they were fetched for, so a slow response for an old key is simply ignored.
 */
export function useLoaded(key, load) {
  const [state, setState] = useState(null); // { key, data } | { key, error }
  const loadRef = useRef(load);
  useEffect(() => { loadRef.current = load; });
  useEffect(() => {
    if (key == null) return undefined;
    let cancelled = false;
    loadRef.current()
      .then(data => { if (!cancelled) setState({ key, data }); })
      .catch(() => { if (!cancelled) setState({ key, error: true }); });
    return () => { cancelled = true; };
  }, [key]);
  const mine = key != null && state?.key === key ? state : null;
  return { data: mine?.data ?? null, error: !!mine?.error, loading: key != null && !mine };
}
