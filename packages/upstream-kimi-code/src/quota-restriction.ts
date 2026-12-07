import type { KimiCodeUpstreamState } from './state.ts';
import { readKimiCodeUsage } from './usage.ts';
import type { QuotaWindow } from '@floway-dev/upstream';

export const kimiCodeQuotaExhaustedUntil = (
  state: KimiCodeUpstreamState,
  now: number,
): number | undefined => {
  const observation = state.usageProbe?.observation;
  if (observation === undefined || observation === null) return undefined;
  let latest: number | undefined;
  for (const window of readKimiCodeUsage(observation.data).windows) {
    if (window.usedRatio < 1) continue;
    const reset = Date.parse(window.resetsAt);
    if (Number.isFinite(reset) && reset > now && (latest === undefined || reset > latest)) {
      latest = reset;
    }
  }
  return latest;
};

export const kimiCodeQuotaWindows = (state: KimiCodeUpstreamState): QuotaWindow[] => {
  const observation = state.usageProbe?.observation;
  if (observation === undefined || observation === null) return [];
  return readKimiCodeUsage(observation.data).windows.map(window => ({
    remaining: 1 - window.usedRatio,
    resetsAt: Date.parse(window.resetsAt),
  }));
};
