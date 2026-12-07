import type { ClaudeCodeQuotaSnapshotEntry } from './state.ts';
import type { QuotaWindow } from '@floway-dev/upstream';

export const claudeCodeQuotaWindows = (snapshot: ClaudeCodeQuotaSnapshotEntry | null): QuotaWindow[] => {
  if (snapshot === null) return [];
  const windows: QuotaWindow[] = [];
  for (const window of [snapshot.data.fiveHour, snapshot.data.sevenDay]) {
    const utilization = window?.utilization ?? null;
    const reset = window?.reset ?? null;
    if (utilization === null || reset === null) continue;
    const resetsAt = Date.parse(reset);
    if (!Number.isFinite(resetsAt)) continue;
    windows.push({ remaining: 1 - utilization, resetsAt });
  }
  return windows;
};
