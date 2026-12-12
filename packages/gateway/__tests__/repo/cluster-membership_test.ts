import { describe, expect, test } from 'vitest';

import { InMemoryRepo } from './memory.ts';
import { createSqliteTestDb } from './test-sqlite.ts';
import { saveUpstreamForTest } from './upstreams.ts';
import { SqlRepo } from '../../src/repo/sql.ts';
import type { Repo } from '../../src/repo/types.ts';
import { stubUpstreamModel } from '@floway-dev/test-utils';
import type { UpstreamRecord } from '@floway-dev/upstream';

const FACTORIES: Array<readonly [string, () => Promise<Repo>]> = [
  ['memory', async () => new InMemoryRepo()],
  ['sql', async () => new SqlRepo(await createSqliteTestDb())],
];

const clusterRecord = (id: string, overrides: Partial<UpstreamRecord> = {}): UpstreamRecord => ({
  id,
  kind: 'cluster',
  name: `Cluster ${id}`,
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

const customRecord = (id: string, overrides: Partial<UpstreamRecord> = {}): UpstreamRecord => ({
  id,
  kind: 'custom',
  name: `Upstream ${id}`,
  enabled: true,
  usageRefreshIntervalMinutes: 0,
  sortOrder: 0,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  config: {
    baseUrl: `https://${id}.example.com`,
    apiKey: 'sk-test',
    endpoints: { openaiChatCompletions: {} },
    ingressHeadersRules: [],
    modelsFetch: { enabled: false, authStyle: 'bearer' },
  },
  state: null,
  flagOverrides: {},
  disabledPublicModelIds: [],
  proxyFallbackList: [],
  modelPrefix: null,
  hue: 120,
  clusterId: null,
  clusterWeight: null,
  ...overrides,
});

describe.each(FACTORIES)('cluster membership repository (%s)', (_label, makeRepo) => {
  test('moves upstreams into and out of a cluster, updates weights, reorders members, and keeps top-level reorder isolated', async () => {
    const repo = await makeRepo();
    await saveUpstreamForTest(repo.upstreams, clusterRecord('c1', { sortOrder: 0 }));
    await saveUpstreamForTest(repo.upstreams, customRecord('u1', { sortOrder: 1 }));
    await saveUpstreamForTest(repo.upstreams, customRecord('u2', { sortOrder: 2 }));
    await saveUpstreamForTest(repo.upstreams, customRecord('u3', { sortOrder: 3 }));

    // Clusters are never due for model refresh.
    const due = await repo.upstreams.listDueModelsRefresh(1, Date.now());
    expect(due.map(item => item.id)).not.toContain('c1');

    // Move u1 and u2 into c1.
    const m1 = await repo.upstreams.moveIntoCluster('u1', 'c1', 60);
    const m2 = await repo.upstreams.moveIntoCluster('u2', 'c1', 40);
    expect(m1?.clusterId).toBe('c1');
    expect(m1?.clusterWeight).toBe(60);
    expect(m2?.clusterId).toBe('c1');
    expect(m2?.clusterWeight).toBe(40);

    // Rejects moving a cluster into another cluster or moving an already-member upstream.
    await saveUpstreamForTest(repo.upstreams, clusterRecord('c2', { sortOrder: 4 }));
    expect(await repo.upstreams.moveIntoCluster('c2', 'c1', 100)).toBeNull();
    expect(await repo.upstreams.moveIntoCluster('u1', 'c2', 100)).toBeNull();

    // Update member weight & reorder members.
    const reweighted = await repo.upstreams.updateMemberWeight('u2', 80);
    expect(reweighted?.clusterWeight).toBe(80);
    expect(await repo.upstreams.reorderClusterMembers('c1', ['u2', 'u1'])).toBe(true);
    expect((await repo.upstreams.listMembersByClusterId('c1')).map(m => m.id)).toEqual(['u2', 'u1']);

    // Top-level reorder only operates on non-members (c1, u3, c2).
    const reorderedTop = await repo.upstreams.reorder(
      ['c1', 'u3', 'c2'],
      [{ id: 'u3', sortOrder: 0 }, { id: 'c1', sortOrder: 1 }, { id: 'c2', sortOrder: 2 }],
    );
    expect(reorderedTop).not.toBeNull();

    // Move u2 back out to top-level.
    const released = await repo.upstreams.moveOutOfCluster('u2');
    expect(released?.clusterId).toBeNull();
    expect(released?.clusterWeight).toBeNull();
    expect((await repo.upstreams.listMembersByClusterId('c1')).map(m => m.id)).toEqual(['u1']);
  });

  test('deleteCluster enforces member action (has_members, release, delete)', async () => {
    const repo = await makeRepo();
    await saveUpstreamForTest(repo.upstreams, clusterRecord('c_rel', { sortOrder: 0 }));
    await saveUpstreamForTest(repo.upstreams, customRecord('m_rel', { clusterId: 'c_rel', clusterWeight: 100, sortOrder: 0 }));
    expect(await repo.upstreams.deleteCluster('c_rel')).toEqual({ ok: false, error: 'has_members' });
    expect(await repo.upstreams.deleteCluster('c_rel', 'release')).toEqual({ ok: true });
    expect(await repo.upstreams.getById('c_rel')).toBeNull();
    const afterRelease = await repo.upstreams.getById('m_rel');
    expect(afterRelease?.clusterId).toBeNull();
    expect(afterRelease?.clusterWeight).toBeNull();

    await saveUpstreamForTest(repo.upstreams, clusterRecord('c_del', { sortOrder: 1 }));
    await saveUpstreamForTest(repo.upstreams, customRecord('m_del', { clusterId: 'c_del', clusterWeight: 50, sortOrder: 0 }));
    expect(await repo.upstreams.deleteCluster('c_del', 'delete')).toEqual({ ok: true });
    expect(await repo.upstreams.getById('c_del')).toBeNull();
    expect(await repo.upstreams.getById('m_del')).toBeNull();
  });

  test('upstreamModels resolve, listCatalog, and listAddressableIdsForUpstreams enforce cluster membership and global sort order', async () => {
    const repo = await makeRepo();
    await saveUpstreamForTest(repo.upstreams, customRecord('standalone_first', { sortOrder: 0 }));
    await saveUpstreamForTest(repo.upstreams, clusterRecord('cluster_a', { sortOrder: 1 }));
    await saveUpstreamForTest(repo.upstreams, customRecord('member_a1', { clusterId: 'cluster_a', clusterWeight: 60, sortOrder: 0 }));
    await saveUpstreamForTest(repo.upstreams, customRecord('member_a2', { clusterId: 'cluster_a', clusterWeight: 40, sortOrder: 1 }));
    await saveUpstreamForTest(repo.upstreams, clusterRecord('cluster_disabled', { enabled: false, sortOrder: 2 }));
    await saveUpstreamForTest(repo.upstreams, customRecord('member_disabled_parent', { clusterId: 'cluster_disabled', clusterWeight: 100, sortOrder: 0 }));

    for (const id of ['standalone_first', 'member_a1', 'member_a2', 'member_disabled_parent']) {
      const stored = (await repo.upstreams.getById(id))!;
      await repo.upstreams.publishModelsRefresh({
        id,
        version: stored.version,
        revision: 1,
        fetchedAt: 1_000,
        models: [{ source: 'auto', model: stubUpstreamModel({ id: 'gpt-5', upstreamModelId: 'gpt-5' }) }],
      });
    }

    // Resolving with all upstreams skips disabled parent cluster and preserves global order.
    const allMatches = await repo.upstreamModels.resolve({ modelIds: ['gpt-5'], upstreamIds: null });
    expect(allMatches.map(m => ({ id: m.upstream.id, clusterId: m.cluster?.id ?? null }))).toEqual([
      { id: 'standalone_first', clusterId: null },
      { id: 'member_a1', clusterId: 'cluster_a' },
      { id: 'member_a2', clusterId: 'cluster_a' },
    ]);

    // API key filter matches top-level cluster IDs, never member IDs directly, and never reorders (D004).
    const filteredByCluster = await repo.upstreamModels.resolve({
      modelIds: ['gpt-5'],
      upstreamIds: ['cluster_a', 'standalone_first'],
    });
    expect(filteredByCluster.map(m => m.upstream.id)).toEqual(['standalone_first', 'member_a1', 'member_a2']);

    const filteredByMember = await repo.upstreamModels.resolve({
      modelIds: ['gpt-5'],
      upstreamIds: ['member_a1'],
    });
    expect(filteredByMember).toEqual([]);

    // listCatalog returns members with parent cluster metadata and omits cluster root rows.
    const catalog = await repo.upstreamModels.listCatalog({ include: ['cluster_a'] });
    expect(catalog.upstreams.map(u => ({ id: u.id, clusterId: u.cluster?.id, weight: u.clusterWeight }))).toEqual([
      { id: 'member_a1', clusterId: 'cluster_a', weight: 60 },
      { id: 'member_a2', clusterId: 'cluster_a', weight: 40 },
    ]);

    // listAddressableIdsForUpstreams attributes member models to their top-level cluster id and deduplicates.
    const addressable = await repo.upstreamModels.listAddressableIdsForUpstreams(['cluster_a', 'standalone_first']);
    expect([...addressable].sort((a, b) => a.upstreamId.localeCompare(b.upstreamId))).toEqual([
      { upstreamId: 'cluster_a', modelId: 'gpt-5', addressableId: 'gpt-5' },
      { upstreamId: 'standalone_first', modelId: 'gpt-5', addressableId: 'gpt-5' },
    ]);
  });
});
