import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  gatewaySpace,
  runFailoverStage,
  type GatewayServices,
} from '../../../src/data-plane/pipelines/common/index.ts';
import {
  createDispatchUpstreamStage,
  setDispatchUpstreamOverridesForTesting,
} from '../../../src/data-plane/pipelines/common/stages/dispatch-upstream.ts';
import type { GatewayModelCandidate } from '../../../src/data-plane/upstreams/resolution.ts';
import type { DumpAccumulator } from '../../../src/dump/accumulator.ts';
import type { DumpRouting } from '../../../src/dump/types.ts';
import { compose, optional, required } from '@floway-dev/pipeline';
import { runPipeline, stubUpstreamModel, stubUpstreamSnapshot } from '@floway-dev/test-utils';
import {
  abortedError,
  operationOk,
  protocolOpSpaces,
  rawError,
} from '@floway-dev/upstream';
import { isClusterMemberCooling, resetClusterCooldown } from '@floway-dev/upstream-cluster';

afterEach(() => {
  setDispatchUpstreamOverridesForTesting(null);
  resetClusterCooldown();
  vi.restoreAllMocks();
});

const clusterCandidate = (memberId: string, name: string): GatewayModelCandidate => ({
  upstream: stubUpstreamSnapshot({
    id: memberId,
    kind: 'chatgpt',
    name,
    cluster: { id: 'up_cluster', name: 'Main Pool' },
  }),
  model: stubUpstreamModel({ id: 'gpt-5', upstreamModelId: 'gpt-5' }),
  cluster: { id: 'up_cluster', name: 'Main Pool' },
});

const captureDump = () => {
  let routing: DumpRouting | null = null;
  const dump = {
    beginFailoverAttempt: () => {},
    consumeFailoverAttemptUpstreamError: () => null,
    markUpstreamAttemptError: () => {},
    setUpstream: () => {},
    error: () => {},
    recordRouting: (value: DumpRouting) => { routing = value; },
  } as unknown as DumpAccumulator;
  return { dump, getRouting: () => routing };
};

const makeServices = (dump: DumpAccumulator): GatewayServices => ({
  auth: {
    user: { id: 1, username: 'admin', passwordHash: null, isAdmin: true, deletedAt: null, createdAt: '' },
    apiKey: {
      id: 'key_test',
      userId: 1,
      name: 'Test Key',
      key: 'sk-test',
      serverSecret: 's',
      createdAt: '',
      upstreamIds: null,
      deletedAt: null,
      dumpRetentionSeconds: 60,
      openaiResponsesRetentionSeconds: 0,
    },
    upstreamIds: null,
  },
  dump,
} as unknown as GatewayServices);

const testPipeline = compose({
  name: 'test:run-failover-routing-trace',
  spaces: [gatewaySpace, protocolOpSpaces.openaiEmbeddings],
  request: {
    candidates: required,
    'inbound.http.headers': required,
    payload: required,
  },
  response: {
    response: required,
    'outbound.http.dialStartedAt': optional,
  },
  stages: [
    runFailoverStage,
    createDispatchUpstreamStage('openaiEmbeddings', {
      unsupportedUpstreamError: () => rawError({ status: 400, headers: [] }, { kind: 'none' }),
    }),
  ],
});

describe('runFailoverStage routing trace and cluster cooldown', () => {
  test('omits routing trace and stdout log on clean first-attempt remote 200', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { dump, getRouting } = captureDump();
    const c1 = clusterCandidate('cm_1', 'Seat 1');
    setDispatchUpstreamOverridesForTesting(new Map([
      ['chatgpt', {
        openaiEmbeddings: async () => ({
          response: operationOk({ status: 200, headers: [] }, { object: 'list', data: [], model: 'gpt-5', usage: { prompt_tokens: 1, total_tokens: 1 } }),
          'outbound.http.dialStartedAt': performance.now(),
        }),
      }],
    ]));

    const { response: { response } } = await runPipeline(
      testPipeline,
      { candidates: [c1], 'inbound.http.headers': [], payload: { input: 'hi' } },
      makeServices(dump),
    );

    expect(response.ok).toBe(true);
    expect(getRouting()).toBeNull();
    expect(logSpy).not.toHaveBeenCalled();
  });

  test('records local 429 skip, cools failed member immediately on Retry-After, and logs failover trace', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { dump, getRouting } = captureDump();
    const c1 = clusterCandidate('cm_1', 'Seat 1');
    const c2 = clusterCandidate('cm_2', 'Seat 2');
    setDispatchUpstreamOverridesForTesting(new Map([
      ['chatgpt', {
        openaiEmbeddings: async req => {
          if (req.upstream.id === 'cm_1') {
            // Local 429 answer (no outbound.http.dialStartedAt stamped) with Retry-After.
            return {
              response: rawError({ status: 429, headers: [['retry-after', '120']] }, { kind: 'none' }),
            };
          }
          return {
            response: operationOk({ status: 200, headers: [] }, { object: 'list', data: [], model: 'gpt-5', usage: { prompt_tokens: 1, total_tokens: 1 } }),
            'outbound.http.dialStartedAt': performance.now(),
          };
        },
      }],
    ]));

    const { response: { response } } = await runPipeline(
      testPipeline,
      { candidates: [c1, c2], 'inbound.http.headers': [], payload: { input: 'hi' } },
      makeServices(dump),
    );

    expect(response.ok).toBe(true);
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
    const c1 = clusterCandidate('cm_1', 'Seat 1');
    setDispatchUpstreamOverridesForTesting(new Map([
      ['chatgpt', {
        openaiEmbeddings: async () => {
          controller.abort();
          return { response: abortedError(controller.signal) };
        },
      }],
    ]));

    const { response: { response } } = await runPipeline(
      testPipeline,
      { candidates: [c1], 'inbound.http.headers': [], payload: { input: 'hi' } },
      makeServices(dump),
      { signal: controller.signal },
    );

    expect(response.ok).toBe(false);
    expect(getRouting()).toBeNull();
    expect(logSpy).not.toHaveBeenCalled();
    expect(isClusterMemberCooling('up_cluster', 'cm_1', 'gpt-5')).toBe(false);
  });
});
