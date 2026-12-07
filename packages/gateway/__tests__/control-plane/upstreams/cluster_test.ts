import { afterEach, describe, expect, test } from 'vitest';

import { saveUpstreamForTest } from '../../repo/upstreams.ts';
import { buildCustomUpstreamRecord, requestApp, setupAppTest } from '../../test-utils/app.ts';
import { recordClusterMemberFailure, resetClusterCooldown } from '@floway-dev/upstream-cluster';

afterEach(() => {
  resetClusterCooldown();
});

const authed = (session: string, method: string, body?: unknown): RequestInit => ({
  method,
  headers: {
    'x-floway-session': session,
    ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
  },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});

describe('cluster control-plane routes, ACLs, API keys, and backup transfer', () => {
  test('creates a cluster, moves members in/out, reorders members, reads cooldowns, and handles delete actions', async () => {
    const { repo, adminSession } = await setupAppTest();
    await repo.upstreams.deleteAll();
    await saveUpstreamForTest(repo.upstreams, buildCustomUpstreamRecord({ id: 'up_a', name: 'A', sortOrder: 0 }));
    await saveUpstreamForTest(repo.upstreams, buildCustomUpstreamRecord({ id: 'up_b', name: 'B', sortOrder: 1 }));

    // Create cluster
    const createRes = await requestApp('/api/upstreams', authed(adminSession, 'POST', {
      kind: 'cluster',
      name: 'Main Cluster',
      enabled: true,
      hue: 210,
      config: { stickiness: { mode: 'session' }, quotaWeighting: true },
    }));
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: string; kind: string; modelsCache: { fetchedAt: number | null }; member_ids?: string[] };
    expect(created.kind).toBe('cluster');
    expect(created.modelsCache.fetchedAt).toBeNull();
    expect(created.member_ids).toEqual([]);

    // Clusters reject direct list-models.
    const listModelsRes = await requestApp(`/api/upstreams/${created.id}/list-models`, authed(adminSession, 'POST'));
    expect(listModelsRes.status).toBe(400);

    // Move up_a and up_b into cluster.
    const moveARes = await requestApp('/api/upstreams/up_a/cluster', authed(adminSession, 'POST', { cluster_id: created.id, weight: 70 }));
    expect(moveARes.status).toBe(200);
    const moveBRes = await requestApp('/api/upstreams/up_b/cluster', authed(adminSession, 'POST', { cluster_id: created.id, weight: 30 }));
    expect(moveBRes.status).toBe(200);

    // Reorder cluster members.
    const reorderRes = await requestApp(`/api/upstreams/${created.id}/members/order`, authed(adminSession, 'PUT', {
      ids: ['up_b', 'up_a'],
    }));
    expect(reorderRes.status).toBe(200);
    expect((await repo.upstreams.listMembersByClusterId(created.id)).map(m => m.id)).toEqual(['up_b', 'up_a']);

    // Read process-local member cooldowns.
    const cooledUntil = Date.now() + 60_000;
    recordClusterMemberFailure(created.id, 'up_a', 'gpt-5', cooledUntil);
    const cooldownRes = await requestApp(`/api/upstreams/${created.id}/members/cooldown`, authed(adminSession, 'GET'));
    expect(cooldownRes.status).toBe(200);
    const cooldownBody = (await cooldownRes.json()) as { members: Array<{ memberId: string; models: Array<{ modelId: string }> }> };
    expect(cooldownBody.members.find(m => m.memberId === 'up_a')?.models.map(m => m.modelId)).toEqual(['gpt-5']);

    // Deleting a non-empty cluster without ?members= returns 409.
    const conflictDelete = await requestApp(`/api/upstreams/${created.id}`, authed(adminSession, 'DELETE'));
    expect(conflictDelete.status).toBe(409);

    // Move up_b out explicitly, then delete cluster with ?members=release.
    const moveOutRes = await requestApp('/api/upstreams/up_b/cluster', authed(adminSession, 'DELETE'));
    expect(moveOutRes.status).toBe(200);
    expect((await repo.upstreams.getById('up_b'))?.clusterId).toBeNull();

    const releaseDelete = await requestApp(`/api/upstreams/${created.id}?members=release`, authed(adminSession, 'DELETE'));
    expect(releaseDelete.status).toBe(200);
    expect(await repo.upstreams.getById(created.id)).toBeNull();
    expect((await repo.upstreams.getById('up_a'))?.clusterId).toBeNull();
  });

  test('API keys and permission rules reject cluster members directly and accept cluster IDs', async () => {
    const { repo, adminSession } = await setupAppTest();
    await repo.upstreams.deleteAll();
    await saveUpstreamForTest(repo.upstreams, buildCustomUpstreamRecord({ id: 'up_member', sortOrder: 0 }));

    const createRes = await requestApp('/api/upstreams', authed(adminSession, 'POST', {
      kind: 'cluster',
      name: 'Pool',
      enabled: true,
      hue: 210,
      config: { stickiness: { mode: 'session' }, quotaWeighting: false },
    }));
    const cluster = (await createRes.json()) as { id: string };
    await repo.upstreams.moveIntoCluster('up_member', cluster.id, 100);

    // API key creation rejects member IDs, accepts cluster IDs.
    const badKeyRes = await requestApp('/api/keys', authed(adminSession, 'POST', {
      name: 'Member Key',
      upstream_ids: ['up_member'],
    }));
    expect(badKeyRes.status).toBe(400);

    const goodKeyRes = await requestApp('/api/keys', authed(adminSession, 'POST', {
      name: 'Cluster Key',
      upstream_ids: [cluster.id],
    }));
    expect(goodKeyRes.status).toBe(201);

    // Access control rules reject targeting a cluster member directly.
    const badPermRes = await requestApp('/api/access-records', authed(adminSession, 'POST', {
      principal: { kind: 'user', id: 2 },
      scope: { kind: 'upstream', upstreamId: 'up_member' },
      sortOrder: 0,
      values: { 'Upstream.Edit': 'full' },
    }));
    expect(badPermRes.status).toBe(400);
    expect(((await badPermRes.json()) as { error: string }).error.toLowerCase()).toContain('cluster');

    // Granting Upstream.Edit on the cluster allows reading & editing its member.
    const goodPermRes = await requestApp('/api/access-records', authed(adminSession, 'POST', {
      principal: { kind: 'user', id: 2 },
      scope: { kind: 'upstream', upstreamId: cluster.id },
      sortOrder: 0,
      values: { 'Upstream.Edit': 'full', 'Upstream.Audit': true },
    }));
    expect(goodPermRes.status).toBe(201);

    const userSession = (await repo.sessions.create(2)).id;
    const memberGetRes = await requestApp('/api/upstreams/up_member', authed(userSession, 'GET'));
    expect(memberGetRes.status).toBe(200);
  });

  test('backup v28 round-trips clusters and members, and v27 import remains backward compatible', async () => {
    const { repo, adminSession } = await setupAppTest();
    await repo.upstreams.deleteAll();
    const createRes = await requestApp('/api/upstreams', authed(adminSession, 'POST', {
      kind: 'cluster',
      name: 'Export Cluster',
      enabled: true,
      hue: 210,
      config: { stickiness: { mode: 'none' }, quotaWeighting: true },
    }));
    const cluster = (await createRes.json()) as { id: string };
    await saveUpstreamForTest(repo.upstreams, buildCustomUpstreamRecord({
      id: 'up_member_export',
      name: 'Export Member',
      clusterId: cluster.id,
      clusterWeight: 75,
      sortOrder: 0,
    }));

    const exportRes = await requestApp('/api/export', authed(adminSession, 'GET'));
    expect(exportRes.status).toBe(200);
    const exported = (await exportRes.json()) as { version: number; data: Record<string, unknown> };
    expect(exported.version).toBe(28);

    // Re-import v28 verbatim.
    const reimportRes = await requestApp('/api/import', authed(adminSession, 'POST', {
      mode: 'replace',
      version: 28,
      data: exported.data,
    }));
    expect(reimportRes.status).toBe(200);
    const restoredMember = await repo.upstreams.getById('up_member_export');
    expect(restoredMember?.clusterId).toBe(cluster.id);
    expect(restoredMember?.clusterWeight).toBe(75);

    // Import legacy v27 payload with randomizeUpstreams on an API key (stripped cleanly).
    const v27Data = {
      ...exported.data,
      upstreams: [],
      apiKeys: [
        {
          id: 'key_legacy',
          userId: 1,
          name: 'Legacy Key',
          key: 'sk-legacy-v27',
          serverSecret: '33'.repeat(32),
          createdAt: '2026-01-01T00:00:00.000Z',
          upstreamIds: null,
          randomizeUpstreams: true,
          deletedAt: null,
          dumpRetentionSeconds: null,
          openaiResponsesRetentionSeconds: 0,
        },
      ],
    };
    // Replace-mode import clears prior sessions, so create a fresh admin session for the v27 check.
    const refreshedAdminSession = (await repo.sessions.create(1)).id;
    const v27Res = await requestApp('/api/import', authed(refreshedAdminSession, 'POST', {
      mode: 'replace',
      version: 27,
      data: v27Data,
    }));
    expect(v27Res.status).toBe(200);
    const restoredLegacy = await repo.apiKeys.findByRawKey('sk-legacy-v27');
    expect(restoredLegacy?.name).toBe('Legacy Key');
    expect('randomizeUpstreams' in (restoredLegacy as unknown as Record<string, unknown>)).toBe(false);
  });
});
