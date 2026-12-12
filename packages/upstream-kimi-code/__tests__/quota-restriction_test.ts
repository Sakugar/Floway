import { expect, test } from 'vitest';

import { recentState, record, usage } from './fixtures.ts';
import { kimiCodePipelines } from '../src/pipelines/index.ts';
import { kimiCodeQuotaExhaustedUntil, kimiCodeQuotaWindows } from '../src/quota-restriction.ts';
import type { KimiCodeUpstreamState } from '../src/state.ts';
import { getHeader } from '@floway-dev/pipeline';
import { runPipeline, stubUpstreamModel, stubUpstreamRuntimeRepo, stubUpstreamServices } from '@floway-dev/test-utils';
import { toUpstreamSnapshot } from '@floway-dev/upstream';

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
  const upstreamRecord = { ...record({ state: spentState() }), version: 1 };
  let dialed = false;
  const services = stubUpstreamServices({
    http: {
      fetcher: () => async () => {
        dialed = true;
        return new Response('{}');
      },
    },
    repo: stubUpstreamRuntimeRepo({
      upstreams: {
        getById: async () => upstreamRecord,
        saveState: async () => {},
      },
    }),
  });
  const { response: { response } } = await runPipeline(
    kimiCodePipelines.openaiChatCompletions,
    {
      upstream: toUpstreamSnapshot(upstreamRecord),
      model: stubUpstreamModel({ id: 'kimi-for-coding', upstreamData: { standardModelId: 'kimi-for-coding' } }),
      payload: { messages: [{ role: 'user', content: 'hello' }] },
    },
    services,
  );
  expect(dialed).toBe(false);
  expect(response.ok).toBe(false);
  if (response.ok || response.error.kind !== 'raw') return;
  expect(response.error.head.status).toBe(429);
  expect(Number(getHeader(response.error.head.headers, 'retry-after'))).toBeGreaterThan(0);
});

test('kimiCodeQuotaWindows reports what is left of every window', () => {
  expect(kimiCodeQuotaWindows(spentState())).toEqual([
    { remaining: 0, resetsAt: Date.parse(reset) },
    { remaining: 0.5, resetsAt: Date.parse('2026-11-20T00:00:00Z') },
  ]);
  expect(kimiCodeQuotaWindows({ usageProbe: null, accountProbe: null })).toEqual([]);
});
