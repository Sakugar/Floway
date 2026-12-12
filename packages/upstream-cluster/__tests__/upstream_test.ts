import { expect, test } from 'vitest';

import { clusterUpstreamRegistration } from '../src/index.ts';
import { stubUpstreamRuntimeRepo, testFetcher } from '@floway-dev/test-utils';
import type { UpstreamRecord } from '@floway-dev/upstream';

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

test('clusterUpstreamRegistration registers a virtual upstream with no direct models or pipelines', async () => {
  expect(clusterUpstreamRegistration.kind).toBe('cluster');
  expect(clusterUpstreamRegistration.pipelines).toEqual({});
  expect(await clusterUpstreamRegistration.getModels(record, { fetcher: testFetcher, repo: stubUpstreamRuntimeRepo() })).toEqual([]);
});
