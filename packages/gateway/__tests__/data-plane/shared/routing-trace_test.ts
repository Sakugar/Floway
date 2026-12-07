import { afterEach, describe, expect, test, vi } from 'vitest';

import { iterateCandidates } from '../../../src/data-plane/shared/iterate-candidates.ts';
import type { DumpRouting } from '../../../src/dump/types.ts';
import { mockGatewayCtx } from '../../test-utils/gateway-ctx.ts';
import { stubModelCandidate, stubUpstream } from '@floway-dev/test-utils';
import type { ModelCandidate } from '@floway-dev/upstream';
import { isClusterMemberCooling, resetClusterCooldown } from '@floway-dev/upstream-cluster';

afterEach(() => {
  resetClusterCooldown();
  vi.restoreAllMocks();
});

const clusterCandidate = (memberId: string, name: string): ModelCandidate => ({
  ...stubModelCandidate({
    upstream: {
      upstreamId: memberId,
      kind: 'chatgpt',
      name,
      inboundHeaderAllowlist: [],
      instance: stubUpstream(),
    },
    model: { id: 'gpt-5', upstreamModelId: 'gpt-5' },
  }),
  cluster: { id: 'up_cluster', name: 'Main Pool' },
});

const captureDump = () => {
  let routing: DumpRouting | null = null;
  const dump = {
    recordRouting: (value: DumpRouting) => { routing = value; },
  } as unknown as NonNullable<ReturnType<typeof mockGatewayCtx>['dump']>;
  return { dump, getRouting: () => routing };
};

describe('iterateCandidates routing trace and cluster cooldown', () => {
  test('omits routing trace and stdout log on clean first-attempt remote 200', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { dump, getRouting } = captureDump();
    const ctx = mockGatewayCtx({ dump });
    const c1 = clusterCandidate('cm_1', 'Seat 1');

    const result = await iterateCandidates([c1], 'test', ctx, 'chat', async () => {
      ctx.attempt.timing.upstreamCallStartedAt = performance.now();
      return { type: 'result' as const, http: { status: 200, headers: new Headers() } };
    });

    expect(result.type).toBe('result');
    expect(getRouting()).toBeNull();
    expect(logSpy).not.toHaveBeenCalled();
  });

  test('records local 429 skip, cools failed member immediately on Retry-After, and logs failover trace', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { dump, getRouting } = captureDump();
    const ctx = mockGatewayCtx({ dump });
    const c1 = clusterCandidate('cm_1', 'Seat 1');
    const c2 = clusterCandidate('cm_2', 'Seat 2');

    const result = await iterateCandidates([c1, c2], 'test', ctx, 'chat', async candidate => {
      if (candidate.upstream.upstreamId === 'cm_1') {
        // Local 429 answer (no upstreamCallStartedAt stamped) with Retry-After.
        return {
          type: 'api-error' as const,
          http: { status: 429, headers: new Headers({ 'retry-after': '120' }) },
        };
      }
      ctx.attempt.timing.upstreamCallStartedAt = performance.now();
      return { type: 'result' as const, http: { status: 200, headers: new Headers() } };
    });

    expect(result.type).toBe('result');
    expect(isClusterMemberCooling('up_cluster', 'cm_1', 'gpt-5')).toBe(true);
    expect(isClusterMemberCooling('up_cluster', 'cm_2', 'gpt-5')).toBe(false);

    const routing = getRouting();
    expect(routing).not.toBeNull();
    expect(routing!.candidates).toEqual([
      { upstreamId: 'cm_1', upstreamName: 'Seat 1', cluster: { id: 'up_cluster', name: 'Main Pool' }, modelId: 'gpt-5' },
      { upstreamId: 'cm_2', upstreamName: 'Seat 2', cluster: { id: 'up_cluster', name: 'Main Pool' }, modelId: 'gpt-5' },
    ]);
    expect(routing!.attempts).toHaveLength(2);
    expect(routing!.attempts[0]).toMatchObject({ upstreamId: 'cm_1', modelId: 'gpt-5', outcome: 'status', status: 429, local: true });
    expect(routing!.attempts[1]).toMatchObject({ upstreamId: 'cm_2', modelId: 'gpt-5', outcome: 'ok', status: 200, local: false });

    expect(logSpy).toHaveBeenCalledOnce();
    const logged = JSON.parse(String(logSpy.mock.calls[0]![0])) as Record<string, unknown>;
    expect(logged).toMatchObject({
      floway: 'routing',
      model: 'gpt-5',
      keyId: 'key_test',
      status: 200,
    });
  });

  test('does not emit routing trace when request is aborted', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { dump, getRouting } = captureDump();
    const controller = new AbortController();
    const ctx = mockGatewayCtx({ dump, abortSignal: controller.signal });
    const c1 = clusterCandidate('cm_1', 'Seat 1');

    await expect(iterateCandidates([c1], 'test', ctx, 'chat', async () => {
      controller.abort();
      throw new DOMException('aborted', 'AbortError');
    })).rejects.toThrow();

    expect(getRouting()).toBeNull();
    expect(logSpy).not.toHaveBeenCalled();
    expect(isClusterMemberCooling('up_cluster', 'cm_1', 'gpt-5')).toBe(false);
  });
});
