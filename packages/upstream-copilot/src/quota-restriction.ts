import { isCopilotCreditQuota } from './quota-credits.ts';
import type { CopilotQuotaSnapshotEntry } from './state.ts';
import type { QuotaWindow } from '@floway-dev/upstream';

// Returns the seat reset instant (Unix ms) when metered AI Credits are spent
// and overage is not permitted, or undefined when the seat can serve.
export const copilotQuotaExhaustedUntil = (
  entry: CopilotQuotaSnapshotEntry | null,
  now: number,
): number | undefined => {
  const data = entry?.data;
  if (!data?.reset_at) return undefined;
  const reset = Date.parse(data.reset_at);
  if (!Number.isFinite(reset) || reset <= now) return undefined;
  const spent = Object.entries(data.quotas).some(([quota, detail]) => (
    isCopilotCreditQuota(quota)
    && detail.entitlement > 0
    && !detail.unlimited
    && !detail.overage_permitted
    && detail.quota_remaining <= 0
  ));
  return spent ? reset : undefined;
};

// Metered AI Credits quota windows for quota-weighted cluster scheduling.
export const copilotQuotaWindows = (entry: CopilotQuotaSnapshotEntry | null): QuotaWindow[] => {
  const data = entry?.data;
  if (!data?.reset_at) return [];
  const resetsAt = Date.parse(data.reset_at);
  if (!Number.isFinite(resetsAt)) return [];
  const windows: QuotaWindow[] = [];
  for (const [quota, detail] of Object.entries(data.quotas)) {
    if (!isCopilotCreditQuota(quota) || detail.entitlement <= 0 || detail.unlimited) continue;
    windows.push({ remaining: detail.percent_remaining / 100, resetsAt });
  }
  return windows;
};
