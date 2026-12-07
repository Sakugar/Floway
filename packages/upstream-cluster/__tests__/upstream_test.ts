import { expect, test } from 'vitest';

import { clusterUpstreamModule } from '../src/index.ts';
import { stubUpstreamRuntimeRepo } from '@floway-dev/test-utils';
import { directFetcher, type UpstreamRecord } from '@floway-dev/upstream';

const record: UpstreamRecord = {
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
};

test('clusterUpstreamModule creates a virtual upstream with no direct models', async () => {
  const created = clusterUpstreamModule.create(record);
  expect(created.upstreamId).toBe('up_cluster');
  expect(created.kind).toBe('cluster');
  expect(await created.instance.getModels({ fetcher: directFetcher, repo: stubUpstreamRuntimeRepo() })).toEqual([]);
});
