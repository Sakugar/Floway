import { beforeEach, describe, expect, test } from 'vitest';

import {
  type AffinityIdentity,
  candidateSatisfiesAffinityIdentity,
  defineAffinityRequest,
  selectAffinityCandidates,
} from '../../../src/data-plane/chat/shared/affinity/index.ts';
import {
  orderClusterCandidates,
  resetClusterRoundRobin,
  smoothWeights,
} from '../../../src/data-plane/upstreams/cluster-order.ts';
import {
  extractAnthropicMessagesSessionKey,
  extractChatCompletionsSessionKey,
  extractResponsesSessionKey,
} from '../../../src/data-plane/upstreams/session-key.ts';
import { assertEquals, stubModelCandidate, stubUpstream } from '@floway-dev/test-utils';
import type { ModelCandidate } from '@floway-dev/upstream';

const makeCandidate = (memberId: string, memberName: string, modelId = 'gpt-4o'): ModelCandidate => {
  const scope = {
    bindToUpstream: true,
    key: `${memberId}:${modelId}`,
  };
  return {
    ...stubModelCandidate({
      upstream: {
        upstreamId: memberId,
        kind: 'custom',
        name: memberName,
        inboundHeaderAllowlist: [],
        instance: stubUpstream(),
      },
      model: {
        id: modelId,
        upstreamModelId: modelId,
        kind: 'chat',
        endpoints: { openaiChatCompletions: {} },
        enabledFlags: new Set(),
        opaqueBlobCompatibilityScope: scope,
      },
    }),
    cluster: { id: 'up_cluster', name: 'Cluster' },
  };
};

interface WeightedCandidate {
  readonly candidate: ModelCandidate;
  readonly weight: number;
}

const weighted = (memberId: string, memberName: string, weight: number, modelId = 'gpt-4o'): WeightedCandidate => ({
  candidate: makeCandidate(memberId, memberName, modelId),
  weight,
});

const orderWeighted = (
  entries: readonly WeightedCandidate[],
  options: Omit<Parameters<typeof orderClusterCandidates>[0], 'candidates' | 'weights'>,
) => orderClusterCandidates({
  ...options,
  candidates: entries.map(entry => entry.candidate),
  weights: entries.map(entry => entry.weight),
});

describe('session key extraction', () => {
  test('extracts Responses session key from prompt_cache_key before headers', () => {
    const headers = new Headers({ 'session-id': 'hdr-1', 'x-conversation-id': 'hdr-2' });
    expect(extractResponsesSessionKey({ prompt_cache_key: 'cache-1' }, headers)).toBe('cache-1');
    expect(extractResponsesSessionKey({ prompt_cache_key: '  ' }, headers)).toBe('hdr-1');
    expect(extractResponsesSessionKey({}, new Headers({ 'x-conversation-id': 'hdr-2' }))).toBe('hdr-2');
    expect(extractResponsesSessionKey({})).toBeUndefined();
  });

  test('extracts Chat Completions session key from prompt_cache_key or user', () => {
    expect(extractChatCompletionsSessionKey({ prompt_cache_key: 'k1', user: 'u1' })).toBe('k1');
    expect(extractChatCompletionsSessionKey({ user: 'u1' })).toBe('u1');
    expect(extractChatCompletionsSessionKey({ user: '  ' })).toBeUndefined();
  });

  test('extracts Anthropic Messages session key from metadata.user_id before headers', () => {
    const headers = new Headers({ 'claude-code-session-id': 'cc-1' });
    expect(extractAnthropicMessagesSessionKey({ metadata: { user_id: 'usr-1' } }, headers)).toBe('usr-1');
    expect(extractAnthropicMessagesSessionKey({}, headers)).toBe('cc-1');
    expect(extractAnthropicMessagesSessionKey({ metadata: null })).toBeUndefined();
  });
});

describe('Weight smoothing', () => {
  test('all-zero weights smooth to 100 each', () => {
    assertEquals(smoothWeights([0, 0, 0]), [100, 100, 100]);
  });

  test('average weight < 10 multiplies all weights by 100', () => {
    assertEquals(smoothWeights([1, 2, 3]), [100, 200, 300]);
    assertEquals(smoothWeights([0, 5, 10]), [0, 500, 1000]);
  });

  test('average weight >= 10 preserves weights', () => {
    assertEquals(smoothWeights([10, 20, 30]), [10, 20, 30]);
    assertEquals(smoothWeights([5, 15]), [5, 15]);
  });
});

describe('Weighted HRW (Highest Random Weight) session stickiness', () => {
  test('same session key picks the exact same member and full ordering', () => {
    const candidates = [
      weighted('cm_1', 'Member 1', 10),
      weighted('cm_2', 'Member 2', 20),
      weighted('cm_3', 'Member 3', 70),
    ];

    const order1 = orderWeighted(candidates, { clusterId: 'up_cluster', modelId: 'gpt-4o', sessionKey: 'sess_abc123', stickinessMode: 'session', quotaWeighting: false });
    const order2 = orderWeighted(candidates, { clusterId: 'up_cluster', modelId: 'gpt-4o', sessionKey: 'sess_abc123', stickinessMode: 'session', quotaWeighting: false });

    assertEquals(order1.map(c => c.upstream.upstreamId), order2.map(c => c.upstream.upstreamId));
  });

  test('weight distribution over 10^5 keys matches weight ratios within statistical tolerance', () => {
    const candidates = [
      weighted('cm_1', 'Member 1', 10),
      weighted('cm_2', 'Member 2', 20),
      weighted('cm_3', 'Member 3', 70),
    ];

    const counts: Record<string, number> = { cm_1: 0, cm_2: 0, cm_3: 0 };
    const totalKeys = 100_000;

    for (let i = 0; i < totalKeys; i++) {
      const key = `user_session_key_${i}`;
      const ordered = orderWeighted(candidates, { clusterId: 'up_cluster_1', modelId: 'gpt-4o', sessionKey: key, stickinessMode: 'session', quotaWeighting: false });
      const winnerId = ordered[0]!.upstream.upstreamId;
      counts[winnerId] = (counts[winnerId] ?? 0) + 1;
    }

    const p1 = counts.cm_1! / totalKeys;
    const p2 = counts.cm_2! / totalKeys;
    const p3 = counts.cm_3! / totalKeys;

    expect(p1).toBeGreaterThanOrEqual(0.085);
    expect(p1).toBeLessThanOrEqual(0.115);

    expect(p2).toBeGreaterThanOrEqual(0.185);
    expect(p2).toBeLessThanOrEqual(0.215);

    expect(p3).toBeGreaterThanOrEqual(0.685);
    expect(p3).toBeLessThanOrEqual(0.715);
  });

  test('adding or removing a member only moves sessions that belonged to the changed member', () => {
    const candidatesABC = [
      weighted('cm_A', 'Member A', 30),
      weighted('cm_B', 'Member B', 30),
      weighted('cm_C', 'Member C', 40),
    ];

    const candidatesAC = [
      weighted('cm_A', 'Member A', 30),
      weighted('cm_C', 'Member C', 40),
    ];

    const numKeys = 2000;
    let bSessions = 0;
    let aSessionsPreserved = 0;
    let cSessionsPreserved = 0;

    for (let i = 0; i < numKeys; i++) {
      const key = `session_stability_test_${i}`;
      const winnerABC = orderWeighted(candidatesABC, { clusterId: 'up_cluster', modelId: 'gpt-4o', sessionKey: key, stickinessMode: 'session', quotaWeighting: false })[0]!.upstream.upstreamId;
      const winnerAC = orderWeighted(candidatesAC, { clusterId: 'up_cluster', modelId: 'gpt-4o', sessionKey: key, stickinessMode: 'session', quotaWeighting: false })[0]!.upstream.upstreamId;

      if (winnerABC === 'cm_A') {
        assertEquals(winnerAC, 'cm_A', `Session ${key} moved from A to ${winnerAC} when B was removed`);
        aSessionsPreserved++;
      } else if (winnerABC === 'cm_C') {
        assertEquals(winnerAC, 'cm_C', `Session ${key} moved from C to ${winnerAC} when B was removed`);
        cSessionsPreserved++;
      } else {
        assertEquals(['cm_A', 'cm_C'].includes(winnerAC), true);
        bSessions++;
      }
    }

    expect(aSessionsPreserved).toBeGreaterThan(0);
    expect(cSessionsPreserved).toBeGreaterThan(0);
    expect(bSessions).toBeGreaterThan(0);
  });
});

describe('Round-robin without session key', () => {
  const winners = (candidates: readonly WeightedCandidate[], count: number, modelId = 'gpt-4o', clusterId = 'up_cluster') =>
    Array.from({ length: count }, () => orderWeighted(candidates, { clusterId, modelId, sessionKey: undefined, stickinessMode: 'session', quotaWeighting: false })[0]!.upstream.upstreamId);

  beforeEach(() => resetClusterRoundRobin());

  test('equal weights rotate through every member in turn', () => {
    const candidates = [weighted('cm_1', 'M1', 100), weighted('cm_2', 'M2', 100), weighted('cm_3', 'M3', 100)];
    assertEquals(winners(candidates, 9), ['cm_1', 'cm_2', 'cm_3', 'cm_1', 'cm_2', 'cm_3', 'cm_1', 'cm_2', 'cm_3']);
  });

  test('weights set the exact share over one cycle and picks are interleaved', () => {
    const candidates = [weighted('cm_1', 'M1', 50), weighted('cm_2', 'M2', 30), weighted('cm_3', 'M3', 20)];
    const picked = winners(candidates, 10);
    const counts = (id: string) => picked.filter(p => p === id).length;
    assertEquals([counts('cm_1'), counts('cm_2'), counts('cm_3')], [5, 3, 2]);
    expect(picked.slice(0, 2)).not.toEqual(['cm_1', 'cm_1']);
  });

  test('stickiness mode "none" ignores the session key and rotates', () => {
    const candidates = [weighted('cm_1', 'M1', 100), weighted('cm_2', 'M2', 100)];
    const picked = Array.from({ length: 4 }, () => orderWeighted(candidates, { clusterId: 'up_cluster', modelId: 'gpt-4o', sessionKey: 'fixed', stickinessMode: 'none', quotaWeighting: false })[0]!.upstream.upstreamId);
    assertEquals(picked, ['cm_1', 'cm_2', 'cm_1', 'cm_2']);
  });

  test('each model rotates independently', () => {
    const candidates = [weighted('cm_1', 'M1', 100), weighted('cm_2', 'M2', 100)];
    assertEquals(winners(candidates, 1, 'model-a'), ['cm_1']);
    assertEquals(winners(candidates, 1, 'model-b'), ['cm_1']);
    assertEquals(winners(candidates, 1, 'model-a'), ['cm_2']);
  });

  test('a member that leaves and returns rejoins evenly', () => {
    const all = [weighted('cm_1', 'M1', 100), weighted('cm_2', 'M2', 100), weighted('cm_3', 'M3', 100)];
    winners(all, 3);
    winners([all[0]!, all[1]!], 2);
    const after = winners(all, 6);
    for (const id of ['cm_1', 'cm_2', 'cm_3']) assertEquals(after.filter(p => p === id).length, 2);
  });

  test('fallback order lists every member exactly once', () => {
    const candidates = [weighted('cm_1', 'M1', 100), weighted('cm_2', 'M2', 100), weighted('cm_3', 'M3', 100)];
    const ordered = orderWeighted(candidates, { clusterId: 'up_cluster', modelId: 'gpt-4o', sessionKey: undefined, stickinessMode: 'session', quotaWeighting: false });
    assertEquals(ordered.map(c => c.upstream.upstreamId).sort(), ['cm_1', 'cm_2', 'cm_3']);
  });
});

describe('Affinity compatibility scope per cluster member', () => {
  const upstreamId = 'up_cluster';
  const modelId = 'gpt-4o';

  const makeCandidateWithMemberScope = (memberId: string): ModelCandidate => makeCandidate(memberId, `Member ${memberId}`, modelId);

  test('required opaque state minted by member X only accepts X candidate', () => {
    const candX = makeCandidateWithMemberScope('cm_x');
    const candY = makeCandidateWithMemberScope('cm_y');

    const targetX: AffinityIdentity = {
      upstreamId: 'cm_x',
      modelId,
      opaqueBlobCompatibilityIdentity: {
        upstreamId: 'cm_x',
        key: 'cm_x:gpt-4o',
      },
    };

    const affinity = (requiredTargets: readonly AffinityIdentity[] = []) =>
      defineAffinityRequest(requiredTargets, candidate => {
        const unsatisfiedTargets = requiredTargets.filter(target => !candidateSatisfiesAffinityIdentity(candidate, target));
        return unsatisfiedTargets.length > 0
          ? { kind: 'rejected' }
          : { kind: 'accepted', degrades: false, materialize: () => undefined };
      });

    const selection = selectAffinityCandidates([candY, candX], affinity([targetX]));
    assertEquals('kind' in selection, false);
    if (!('kind' in selection)) {
      assertEquals(selection.candidates.length, 1);
      assertEquals(selection.candidates[0]!.upstream.upstreamId, 'cm_x');
      assertEquals(selection.candidates[0]!.cluster?.id, upstreamId);
    }

    const failedSelection = selectAffinityCandidates([candY], affinity([targetX]));
    assertEquals('kind' in failedSelection && failedSelection.kind, 'routing-unavailable');
  });

  test('optional opaque state minted by member X prefers X and moves it to front', () => {
    const candX = makeCandidateWithMemberScope('cm_x');
    const candY = makeCandidateWithMemberScope('cm_y');

    const targetX: AffinityIdentity = {
      upstreamId: 'cm_x',
      modelId,
      opaqueBlobCompatibilityIdentity: {
        upstreamId: 'cm_x',
        key: 'cm_x:gpt-4o',
      },
    };

    const optionalAffinity = defineAffinityRequest([], candidate => {
      const preserves = candidateSatisfiesAffinityIdentity(candidate, targetX);
      return { kind: 'accepted', degrades: !preserves, materialize: () => undefined };
    });

    const selection = selectAffinityCandidates([candY, candX], optionalAffinity);
    assertEquals('kind' in selection, false);
    if (!('kind' in selection)) {
      assertEquals(selection.candidates.length, 2);
      assertEquals(selection.candidates[0]!.upstream.upstreamId, 'cm_x');
      assertEquals(selection.candidates[1]!.upstream.upstreamId, 'cm_y');
    }
  });
});
