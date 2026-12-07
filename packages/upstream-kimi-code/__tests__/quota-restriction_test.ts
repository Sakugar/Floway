import { expect, test } from 'vitest';

import { recentState, record, usage } from './fixtures.ts';
import { kimiCodeQuotaExhaustedUntil, kimiCodeQuotaWindows } from '../src/quota-restriction.ts';
import type { KimiCodeUpstreamState } from '../src/state.ts';
import { createKimiCodeUpstream } from '../src/upstream.ts';
import { noopUpstreamCallOptions, stubUpstreamModel, withMockedFetch } from '@floway-dev/test-utils';

const reset = '2099-01-01T00:00:00Z';
const spentState = (resetTime = reset): KimiCodeUpstreamState => {
  const data = usage();
  data.usages.limit_5h = { used_ratio: 1, reset_time: resetTime };
  return { ...recentState(), usageProbe: { attemptedAt: 1, observation: { fetchedAt: 1, data }, error: null } };
};

test('a window at its full allowance blocks until its reset', () => {
  expect(kimiCodeQuotaExhaustedUntil(recentState(), Date.now())).toBeUndefined();
  expect(kimiCodeQuotaExhaustedUntil(spentState(), Date.now())).toBe(Date.parse(reset));
  expect(kimiCodeQuotaExhaustedUntil(spentState('2000-01-01T00:00:00Z'), Date.now())).toBeUndefined();
  expect(kimiCodeQuotaExhaustedUntil({ usageProbe: null, accountProbe: null }, Date.now())).toBeUndefined();
});

test('a spent account answers 429 locally without dialing Kimi Code', async () => {
  const upstream = createKimiCodeUpstream(record({ state: spentState() }));
  let dialed = false;
  const result = await withMockedFetch(() => {
    dialed = true;
    return new Response('{}');
  }, () => upstream.instance.callOpenAIChatCompletions(
    stubUpstreamModel({ id: 'kimi-for-coding', upstreamData: { standardModelId: 'kimi-for-coding' } }),
    { messages: [{ role: 'user', content: 'hello' }] }, undefined, noopUpstreamCallOptions(),
  ));
  expect(dialed).toBe(false);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.http.status).toBe(429);
  expect(Number(result.http.headers.get('retry-after'))).toBeGreaterThan(0);
});

test('kimiCodeQuotaWindows reports what is left of every window', () => {
  expect(kimiCodeQuotaWindows(spentState())).toEqual([
    { remaining: 0, resetsAt: Date.parse(reset) },
    { remaining: 0.5, resetsAt: Date.parse('2026-11-20T00:00:00Z') },
  ]);
  expect(kimiCodeQuotaWindows({ usageProbe: null, accountProbe: null })).toEqual([]);
});
