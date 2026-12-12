import type { GatewayModelCandidate } from './resolution.ts';
import type { QuotaWindow } from '@floway-dev/upstream';

const HOUR_MS = 3_600_000;
const MIN_HORIZON_MS = 15 * 60_000;
const UNDATED_HORIZON_MS = 24 * HOUR_MS;

export const sustainableRate = (
  windows: readonly QuotaWindow[] | undefined,
  now: number,
): number | undefined => {
  if (windows === undefined || windows.length === 0) return undefined;
  let slowest: number | undefined;
  for (const window of windows) {
    if (window.resetsAt !== null && window.resetsAt <= now) continue;
    const horizonMs = window.resetsAt === null
      ? UNDATED_HORIZON_MS
      : Math.max(window.resetsAt - now, MIN_HORIZON_MS);
    const remaining = Math.max(0, Math.min(1, window.remaining));
    const rate = remaining / (horizonMs / HOUR_MS);
    if (slowest === undefined || rate < slowest) slowest = rate;
  }
  return slowest;
};

export const quotaWeightFactors = (
  candidates: readonly Pick<GatewayModelCandidate, 'quotaWindows'>[],
  now: number,
): number[] => {
  const rates = candidates.map(candidate => sustainableRate(candidate.quotaWindows, now));
  const known = rates.filter((rate): rate is number => rate !== undefined);
  if (known.length === 0) return candidates.map(() => 1);
  const mean = known.reduce((sum, rate) => sum + rate, 0) / known.length;
  if (mean === 0) return candidates.map(() => 1);
  return rates.map(rate => rate === undefined ? 1 : rate / mean);
};
