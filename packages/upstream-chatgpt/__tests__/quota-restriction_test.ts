import { describe, expect, test } from 'vitest';

import { chatgptPipelines } from '../src/pipelines/index.ts';
import { chatgptQuotaExhaustedUntil, chatgptQuotaWindows } from '../src/quota-restriction.ts';
import type { ChatGPTAccountCredential, ChatGPTQuotaSnapshot, ChatGPTQuotaSnapshotEntryMap } from '../src/state.ts';
import { getHeader } from '@floway-dev/pipeline';
import { runPipeline, stubUpstreamModel, stubUpstreamRuntimeRepo, stubUpstreamServices } from '@floway-dev/test-utils';
import { toUpstreamSnapshot, type UpstreamRecord } from '@floway-dev/upstream';

const NOW = Date.parse('2026-06-05T00:30:00.000Z');

const account = (quotaSnapshot: ChatGPTQuotaSnapshotEntryMap | null): ChatGPTAccountCredential => ({
  chatgptAccountId: 'acc',
  refresh_token: 'rt_v1',
  state: 'active',
  state_updated_at: '2026-06-01T00:00:00.000Z',
  openaiDeviceId: '11111111-2222-4333-8444-555555555555',
  accessToken: null,
  quotaSnapshot,
});

// A successful response's reading with the five-hour window spent.
const spent: ChatGPTQuotaSnapshot = {
  observed_at: '2026-06-05T00:00:00.000Z',
  active_limit: 'premium',
  primary_used_percent: 100,
  primary_reset_after_at: '2026-06-05T01:00:00.000Z',
  secondary_used_percent: 35,
  secondary_reset_after_at: '2026-06-09T00:00:00.000Z',
};

describe('chatgptQuotaExhaustedUntil', () => {
  test('states nothing without snapshots', () => {
    expect(chatgptQuotaExhaustedUntil(account(null), NOW)).toBeUndefined();
    expect(chatgptQuotaExhaustedUntil(account({}), NOW)).toBeUndefined();
  });

  test('dates a spent window from its reset without waiting for a 429', () => {
    expect(chatgptQuotaExhaustedUntil(account({ premium: { fetchedAt: 1, data: spent } }), NOW))
      .toBe(Date.parse('2026-06-05T01:00:00.000Z'));
  });

  test('lets a spent window go once its reset has passed', () => {
    expect(chatgptQuotaExhaustedUntil(account({ premium: { fetchedAt: 1, data: spent } }), Date.parse('2026-06-05T01:00:00.000Z'))).toBeUndefined();
  });

  test('states nothing below 100% or for a spent window with no stated reset', () => {
    expect(chatgptQuotaExhaustedUntil(account({ premium: { fetchedAt: 1, data: { ...spent, primary_used_percent: 99 } } }), NOW)).toBeUndefined();
    const { primary_reset_after_at: _reset, ...undated } = spent;
    expect(chatgptQuotaExhaustedUntil(account({ premium: { fetchedAt: 1, data: undated } }), NOW)).toBeUndefined();
  });

  test('keeps an account with credits serving past its windows', () => {
    expect(chatgptQuotaExhaustedUntil(account({ premium: { fetchedAt: 1, data: { ...spent, credits_has_credits: true } } }), NOW)).toBeUndefined();
  });

  test('waits for every spent window across active limits', () => {
    const weekly: ChatGPTQuotaSnapshot = { ...spent, active_limit: 'codex_bengalfox', secondary_used_percent: 100 };
    expect(chatgptQuotaExhaustedUntil(account({
      premium: { fetchedAt: 1, data: spent },
      codex_bengalfox: { fetchedAt: 1, data: weekly },
    }), NOW)).toBe(Date.parse('2026-06-09T00:00:00.000Z'));
  });
});

test('a spent ChatGPT account answers 429 locally before token refresh or network dial', async () => {
  let dialed = false;
  const futureSpent: ChatGPTQuotaSnapshot = {
    ...spent,
    primary_reset_after_at: '2099-01-01T00:00:00.000Z',
  };
  const upstreamRecord: UpstreamRecord & { version: number } = {
    id: 'up_chatgpt',
    kind: 'chatgpt',
    name: 'ChatGPT',
    enabled: true,
    usageRefreshIntervalMinutes: 0,
    sortOrder: 0,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    config: {
      accounts: [{ email: 'u@example.com', chatgptAccountId: 'acc', chatgptUserId: 'usr', planType: 'plus' }],
    },
    state: { accounts: [account({ premium: { fetchedAt: 1, data: futureSpent } })] },
    flagOverrides: {},
    disabledPublicModelIds: [],
    proxyFallbackList: [],
    modelPrefix: null,
    hue: 210,
    clusterId: null,
    clusterWeight: null,
    version: 1,
  };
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
    chatgptPipelines.openaiResponses,
    {
      upstream: toUpstreamSnapshot(upstreamRecord),
      model: stubUpstreamModel({ id: 'gpt-5', upstreamModelId: 'gpt-5', endpoints: { openaiResponses: {} } }),
      payload: { input: [] },
      'inbound.http.headers': [],
    },
    services,
  );

  expect(dialed).toBe(false);
  expect(response.ok).toBe(false);
  if (response.ok || response.error.kind !== 'raw') return;
  expect(response.error.head.status).toBe(429);
  expect(Number(getHeader(response.error.head.headers, 'retry-after'))).toBeGreaterThan(0);
});

test('chatgptQuotaWindows reports every dated window, and none for an account with credits', () => {
  expect(chatgptQuotaWindows(account({ premium: { fetchedAt: 1, data: spent } }))).toEqual([
    { remaining: 0, resetsAt: Date.parse('2026-06-05T01:00:00.000Z') },
    { remaining: 0.65, resetsAt: Date.parse('2026-06-09T00:00:00.000Z') },
  ]);
  expect(chatgptQuotaWindows(account({ premium: { fetchedAt: 1, data: { ...spent, credits_has_credits: true } } }))).toEqual([]);
});
