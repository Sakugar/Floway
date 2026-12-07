import { chatgptQuotaRestrictionUntil } from './quota.ts';
import type { ChatGPTAccountCredential } from './state.ts';
import type { QuotaWindow } from '@floway-dev/upstream';

// Returns the latest known reset instant (Unix ms) across exhausted windows
// when the account has no paid credits fallback, or undefined if usable.
export const chatgptQuotaExhaustedUntil = (
  account: ChatGPTAccountCredential,
  now: number,
): number | undefined => {
  let latest: number | undefined;
  for (const snapshot of Object.values(account.quotaSnapshot ?? {})) {
    if (snapshot.data.credits_has_credits === true) continue;
    const untilIso = chatgptQuotaRestrictionUntil(snapshot.data);
    if (untilIso === undefined) continue;
    const instant = Date.parse(untilIso);
    if (Number.isFinite(instant) && instant > now && (latest === undefined || instant > latest)) {
      latest = instant;
    }
  }
  return latest;
};

// Every observed quota window for quota-weighted cluster scheduling.
// Accounts with credits are not window-bound, so return empty (keep base weight).
export const chatgptQuotaWindows = (account: ChatGPTAccountCredential): QuotaWindow[] => {
  const snapshots = Object.values(account.quotaSnapshot ?? {});
  if (snapshots.some(snapshot => snapshot.data.credits_has_credits === true)) return [];
  const windows: QuotaWindow[] = [];
  for (const snapshot of snapshots) {
    const pairs = [
      [snapshot.data.primary_used_percent, snapshot.data.primary_reset_after_at],
      [snapshot.data.secondary_used_percent, snapshot.data.secondary_reset_after_at],
    ] as const;
    for (const [used, reset] of pairs) {
      if (used === undefined || !Number.isFinite(used) || reset === undefined) continue;
      const resetsAt = Date.parse(reset);
      if (!Number.isFinite(resetsAt)) continue;
      windows.push({ remaining: 1 - used / 100, resetsAt });
    }
  }
  return windows;
};
