/**
 * Loads conditions for a point and keeps the summary current.
 *
 * Keyed on the 0.1° grid cell, so panning within a town does not refetch.
 * The summary re-evaluates every minute (the hour changes, the rain moves);
 * the data itself refreshes when its 1 h cache expires.
 *
 * A failed load is retried by itself — after 30 s, then less often (up to
 * every 5 min), and at once when the phone comes back online. Without this a
 * phone that opened the app with no connection showed "Weather is unavailable"
 * until the next hourly refresh (owner, 2026-12-01).
 */

import { useEffect, useMemo, useState } from 'react';

import { CONDITIONS_RETRY_FIRST_MS, CONDITIONS_RETRY_MAX_MS, CONDITIONS_TTL_MS } from '../../config';
import { loadConditions, snapToGrid } from '../../data/sources/openMeteoSource';
import { summarise, type ConditionsSummary } from '../../lib/conditions/summary';
import type { Conditions } from '../../lib/conditions/types';

// One member per status. A shared `status: 'idle' | 'loading'` member defeats
// narrowing and silently turns destructured fields into `any`.
export type ConditionsState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | {
      readonly status: 'ready';
      readonly conditions: Conditions;
      readonly summary: ConditionsSummary;
    };

const MINUTE = 60_000;

export function useConditions(point: { lat: number; lng: number } | undefined): ConditionsState {
  const cellLat = point === undefined ? undefined : snapToGrid(point.lat);
  const cellLng = point === undefined ? undefined : snapToGrid(point.lng);
  const [conditions, setConditions] = useState<Conditions | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [now, setNow] = useState(() => Date.now());
  const [refreshToken, setRefreshToken] = useState(0);
  const [failures, setFailures] = useState(0);

  useEffect(() => {
    if (cellLat === undefined || cellLng === undefined) return;
    const controller = new AbortController();
    setError(undefined);
    void loadConditions(cellLat, cellLng, controller.signal).then((outcome) => {
      if (controller.signal.aborted) return;
      if (outcome.ok) {
        setConditions(outcome.conditions);
        setFailures(0);
      } else {
        setError(outcome.message);
        setFailures((n) => n + 1);
      }
    });
    return () => controller.abort();
  }, [cellLat, cellLng, refreshToken]);

  // Retry a failed load: soon, then backing off.
  useEffect(() => {
    if (error === undefined || failures === 0) return;
    const wait = Math.min(CONDITIONS_RETRY_FIRST_MS * 2 ** (failures - 1), CONDITIONS_RETRY_MAX_MS);
    const timer = setTimeout(() => setRefreshToken((t) => t + 1), wait);
    return () => clearTimeout(timer);
  }, [error, failures]);

  // Back online after a failure: try again right away.
  useEffect(() => {
    if (error === undefined) return;
    const retry = (): void => setRefreshToken((t) => t + 1);
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [error]);

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), MINUTE);
    const refresh = setInterval(() => setRefreshToken((t) => t + 1), CONDITIONS_TTL_MS);
    return () => {
      clearInterval(tick);
      clearInterval(refresh);
    };
  }, []);

  const summary = useMemo(
    () => (conditions === undefined ? undefined : summarise(conditions, now)),
    [conditions, now],
  );

  if (conditions !== undefined && summary !== undefined) {
    return { status: 'ready', conditions, summary };
  }
  if (error !== undefined) return { status: 'error', message: error };
  return point === undefined ? { status: 'idle' } : { status: 'loading' };
}
