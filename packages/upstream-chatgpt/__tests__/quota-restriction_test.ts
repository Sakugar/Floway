import { describe, expect, test } from 'vitest';

import { callChatGPTOpenAIResponses } from '../src/fetch.ts';
import { chatgptQuotaExhaustedUntil, chatgptQuotaWindows } from '../src/quota-restriction.ts';
import type { ChatGPTAccountCredential, ChatGPTQuotaSnapshot, ChatGPTQuotaSnapshotEntryMap } from '../src/state.ts';
import { noopUpstreamCallOptions, stubUpstreamModel, withMockedFetch } from '@floway-dev/test-utils';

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
  const result = await withMockedFetch(() => {
    dialed = true;
    return new Response('{}');
  }, () => callChatGPTOpenAIResponses({
    upstreamId: 'up_chatgpt',
    account: account({ premium: { fetchedAt: 1, data: futureSpent } }),
    model: stubUpstreamModel({ id: 'gpt-5', upstreamModelId: 'gpt-5', endpoints: { openaiResponses: {} } }),
    body: { input: [] },
    headers: new Headers(),
    effects: {
      persistRefreshTokenRotation: async () => {},
      persistTerminalState: async () => {},
    },
    call: noopUpstreamCallOptions(),
  }));

  expect(dialed).toBe(false);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.http.status).toBe(429);
  expect(Number(result.http.headers.get('retry-after'))).toBeGreaterThan(0);
});

test('chatgptQuotaWindows reports every dated window, and none for an account with credits', () => {
  expect(chatgptQuotaWindows(account({ premium: { fetchedAt: 1, data: spent } }))).toEqual([
    { remaining: 0, resetsAt: Date.parse('2026-06-05T01:00:00.000Z') },
    { remaining: 0.65, resetsAt: Date.parse('2026-06-09T00:00:00.000Z') },
  ]);
  expect(chatgptQuotaWindows(account({ premium: { fetchedAt: 1, data: { ...spent, credits_has_credits: true } } }))).toEqual([]);
});
