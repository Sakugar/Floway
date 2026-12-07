import { expect, test } from 'vitest';

import { claudeCodeQuotaWindows } from '../src/quota-windows.ts';
import type { ClaudeCodeQuotaSnapshotEntry } from '../src/state.ts';

const makeSnapshot = (
  fiveHour: ClaudeCodeQuotaSnapshotEntry['data']['fiveHour'],
  sevenDay: ClaudeCodeQuotaSnapshotEntry['data']['sevenDay'],
): ClaudeCodeQuotaSnapshotEntry => ({
  fetchedAt: 1,
  data: {
    status: 'allowed',
    reset: null,
    fallbackAvailable: null,
    fallbackPercentage: null,
    representativeClaim: null,
    overage: null,
    fiveHour,
    sevenDay,
    raw: {},
  },
});

test('claudeCodeQuotaWindows converts fiveHour and sevenDay utilizations into remaining fractions', () => {
  expect(claudeCodeQuotaWindows(null)).toEqual([]);
  const snapshot = makeSnapshot(
    { status: 'allowed', utilization: 0.25, reset: '2026-11-01T05:00:00.000Z' },
    { status: 'allowed', utilization: 0.8, reset: '2026-11-08T00:00:00.000Z', surpassedThreshold: false },
  );
  const windows = claudeCodeQuotaWindows(snapshot);
  expect(windows).toHaveLength(2);
  expect(windows[0]!.remaining).toBeCloseTo(0.75);
  expect(windows[0]!.resetsAt).toBe(Date.parse('2026-11-01T05:00:00.000Z'));
  expect(windows[1]!.remaining).toBeCloseTo(0.2);
  expect(windows[1]!.resetsAt).toBe(Date.parse('2026-11-08T00:00:00.000Z'));
});

test('claudeCodeQuotaWindows skips missing or undated windows', () => {
  const snapshot = makeSnapshot(
    { status: 'allowed', utilization: null, reset: '2026-11-01T05:00:00.000Z' },
    { status: 'allowed', utilization: 0.5, reset: null, surpassedThreshold: null },
  );
  expect(claudeCodeQuotaWindows(snapshot)).toEqual([]);
});
