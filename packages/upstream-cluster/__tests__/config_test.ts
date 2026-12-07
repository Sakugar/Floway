import { describe, expect, test } from 'vitest';

import { assertClusterUpstreamRecord, parseClusterUpstreamConfig } from '../src/config.ts';
import type { UpstreamRecord } from '@floway-dev/upstream';

const baseClusterRecord = (overrides: Partial<UpstreamRecord> = {}): UpstreamRecord => ({
  id: 'up_cluster',
  kind: 'cluster',
  name: 'Cluster',
  enabled: true,
  usageRefreshIntervalMinutes: 0,
  sortOrder: 0,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  config: { stickiness: { mode: 'session' }, quotaWeighting: false },
  state: null,
  flagOverrides: {},
  disabledPublicModelIds: [],
  proxyFallbackList: [],
  modelPrefix: null,
  hue: 210,
  clusterId: null,
  clusterWeight: null,
  ...overrides,
});

describe('parseClusterUpstreamConfig', () => {
  test('defaults stickiness to session and quotaWeighting to false', () => {
    expect(parseClusterUpstreamConfig({})).toEqual({
      stickiness: { mode: 'session' },
      quotaWeighting: false,
    });
  });

  test('accepts explicit stickiness and quotaWeighting values', () => {
    expect(parseClusterUpstreamConfig({ stickiness: { mode: 'none' }, quotaWeighting: true })).toEqual({
      stickiness: { mode: 'none' },
      quotaWeighting: true,
    });
  });

  test.each([
    ['non-object config', null],
    ['embedded models', { models: [] }],
    ['legacy embedded members', { members: [] }],
    ['invalid stickiness mode', { stickiness: { mode: 'sticky' } }],
    ['non-boolean quotaWeighting', { quotaWeighting: 'yes' }],
  ])('rejects %s', (_label, value) => {
    expect(() => parseClusterUpstreamConfig(value)).toThrow();
  });
});

describe('assertClusterUpstreamRecord', () => {
  test('accepts valid cluster record', () => {
    const parsed = assertClusterUpstreamRecord(baseClusterRecord());
    expect(parsed.kind).toBe('cluster');
    expect(parsed.config).toEqual({ stickiness: { mode: 'session' }, quotaWeighting: false });
  });

  test.each([
    ['wrong kind', { kind: 'custom' as const }],
    ['flagOverrides', { flagOverrides: { 'vendor-deepseek': true } }],
    ['disabledPublicModelIds', { disabledPublicModelIds: ['gpt-5'] }],
    ['modelPrefix', { modelPrefix: { prefix: 'p/', addressable: ['prefixed' as const], listed: ['prefixed' as const] } }],
    ['proxyFallbackList', { proxyFallbackList: [{ id: 'direct_fetch' }] }],
  ])('rejects %s', (_label, overrides) => {
    expect(() => assertClusterUpstreamRecord(baseClusterRecord(overrides))).toThrow();
  });
});
