import { expect, test } from 'vitest';

import { stubCopilotServices } from './helpers.ts';
import { copilotPipelines } from '../src/pipelines/index.ts';
import { copilotQuotaExhaustedUntil, copilotQuotaWindows } from '../src/quota-restriction.ts';
import type { CopilotQuotaDetail } from '../src/quota.ts';
import type { CopilotQuotaSnapshotEntry } from '../src/state.ts';
import { getHeader } from '@floway-dev/pipeline';
import { runPipeline, stubUpstreamModel, stubUpstreamRuntimeRepo } from '@floway-dev/test-utils';
import { toUpstreamSnapshot, type UpstreamRecord } from '@floway-dev/upstream';

const reset = '2099-01-01T00:00:00Z';
const credits = (overrides: Partial<CopilotQuotaDetail> = {}): CopilotQuotaDetail => ({
  entitlement: 1000, overage_count: 0, overage_permitted: false, percent_remaining: 0, quota_remaining: 0, unlimited: false, ...overrides,
});
const entry = (detail: CopilotQuotaDetail, resetAt: string | null = reset): CopilotQuotaSnapshotEntry => ({
  fetchedAt: 1,
  data: { observed_at: '2026-11-01T00:00:00Z', reset_at: resetAt, quotas: { premium_interactions: detail } },
});

test('a metered seat with no credits and no overage blocks until it resets', () => {
  const now = Date.now();
  expect(copilotQuotaExhaustedUntil(entry(credits()), now)).toBe(Date.parse(reset));
  expect(copilotQuotaExhaustedUntil(null, now)).toBeUndefined();
  expect(copilotQuotaExhaustedUntil(entry(credits({ quota_remaining: 1, percent_remaining: 0.1 })), now)).toBeUndefined();
  expect(copilotQuotaExhaustedUntil(entry(credits({ overage_permitted: true })), now)).toBeUndefined();
  expect(copilotQuotaExhaustedUntil(entry(credits({ unlimited: true, entitlement: -1 })), now)).toBeUndefined();
  // A free seat's premium bucket does not apply to it rather than being spent.
  expect(copilotQuotaExhaustedUntil(entry(credits({ entitlement: 0 })), now)).toBeUndefined();
  expect(copilotQuotaExhaustedUntil(entry(credits(), null), now)).toBeUndefined();
  expect(copilotQuotaExhaustedUntil(entry(credits(), '2000-01-01T00:00:00Z'), now)).toBeUndefined();
});

test('a spent seat answers 429 locally without dialing Copilot', async () => {
  let dialed = false;
  const upstreamRecord: UpstreamRecord & { version: number } = {
    id: 'up_copilot',
    kind: 'copilot',
    name: 'Copilot',
    enabled: true,
    usageRefreshIntervalMinutes: 0,
    sortOrder: 0,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    config: {
      githubHost: 'github.com',
      githubToken: 'gho_fake',
      user: { id: 1, login: 'tester', name: null, avatar_url: '' },
    },
    state: {
      knownModels: null,
      copilotToken: null,
      quotaSnapshot: entry(credits()),
      seat: null,
    },
    flagOverrides: {},
    disabledPublicModelIds: [],
    proxyFallbackList: [],
    modelPrefix: null,
    hue: 210,
    clusterId: null,
    clusterWeight: null,
    version: 1,
  };
  const services = stubCopilotServices({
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
    copilotPipelines.openaiChatCompletions,
    {
      upstream: toUpstreamSnapshot(upstreamRecord),
      model: stubUpstreamModel({
        id: 'gpt-4o',
        upstreamModelId: 'gpt-4o',
        endpoints: { openaiChatCompletions: {} },
        upstreamData: { rawModels: [{ id: 'gpt-4o', supported_endpoints: ['/chat/completions'] }] },
      }),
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

test('copilotQuotaWindows reports a metered seat\'s credits and nothing for an uncapped one', () => {
  expect(copilotQuotaWindows(entry(credits({ percent_remaining: 40, quota_remaining: 400 })))).toEqual([{ remaining: 0.4, resetsAt: Date.parse(reset) }]);
  expect(copilotQuotaWindows(entry(credits({ unlimited: true, entitlement: -1 })))).toEqual([]);
  expect(copilotQuotaWindows(null)).toEqual([]);
});
