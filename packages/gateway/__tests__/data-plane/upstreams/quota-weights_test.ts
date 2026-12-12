import { describe, expect, test } from 'vitest';

import { orderClusterCandidates, resetClusterRoundRobin } from '../../../src/data-plane/upstreams/cluster-order.ts';
import { quotaWeightFactors, sustainableRate } from '../../../src/data-plane/upstreams/quota-weights.ts';
import type { GatewayModelCandidate } from '../../../src/data-plane/upstreams/resolution.ts';
import { stubUpstreamModel, stubUpstreamSnapshot } from '@floway-dev/test-utils';
import type { QuotaWindow } from '@floway-dev/upstream';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-11-26T00:00:00Z');

const member = (id: string, quotaWindows?: QuotaWindow[]): GatewayModelCandidate => ({
  upstream: stubUpstreamSnapshot({
    id,
    kind: 'chatgpt',
    name: id,
    cluster: { id: 'up_cluster', name: 'Cluster' },
  }),
  model: stubUpstreamModel({
    id: 'gpt-5',
    upstreamModelId: 'gpt-5',
    endpoints: { openaiChatCompletions: {} },
    opaqueBlobCompatibilityScope: { bindToUpstream: true, key: id },
  }),
  cluster: { id: 'up_cluster', name: 'Cluster' },
  ...(quotaWindows === undefined ? {} : { quotaWindows }),
});

describe('sustainableRate', () => {
  test('is the slowest window, as the fraction left per hour until it refills', () => {
    expect(sustainableRate([
      { remaining: 0.9, resetsAt: NOW + 3 * HOUR },
      { remaining: 0.5, resetsAt: NOW + 100 * HOUR },
    ], NOW)).toBeCloseTo(0.005);
  });

  test('skips a window that already refilled and spreads an undated allowance over a day', () => {
    expect(sustainableRate([{ remaining: 0, resetsAt: NOW - 1 }], NOW)).toBeUndefined();
    expect(sustainableRate([{ remaining: 0.48, resetsAt: null }], NOW)).toBeCloseTo(0.02);
    expect(sustainableRate(undefined, NOW)).toBeUndefined();
  });
});

describe('quotaWeightFactors', () => {
  test('favours the allowance that refills soonest with the most left, and keeps silent members at their weight', () => {
    const soon = member('soon', [{ remaining: 0.6, resetsAt: NOW + 10 * HOUR }]);
    const late = member('late', [{ remaining: 0.6, resetsAt: NOW + 150 * HOUR }]);
    const silent = member('silent');
    const [a, b, c] = quotaWeightFactors([soon, late, silent], NOW);
    expect(a! + b!).toBeCloseTo(2);
    expect(a).toBeGreaterThan(b!);
    expect(c).toBe(1);
  });

  test('leaves weights alone when no member reports a usable rate', () => {
    expect(quotaWeightFactors([member('a', [{ remaining: 0, resetsAt: NOW + HOUR }]), member('b')], NOW)).toEqual([1, 1]);
  });
});

describe('orderClusterCandidates with quota weighting', () => {
  test('a spent member is never picked first while another can serve', () => {
    resetClusterRoundRobin();
    const spent = member('spent', [{ remaining: 0, resetsAt: Date.now() + HOUR }]);
    const open = member('open', [{ remaining: 0.5, resetsAt: Date.now() + HOUR }]);
    for (let i = 0; i < 10; i++) {
      const ordered = orderClusterCandidates({ clusterId: 'up_cluster', modelId: 'gpt-5', stickinessMode: 'none', quotaWeighting: true, candidates: [spent, open] });
      expect(ordered[0]!.upstream.id).toBe('open');
    }
    const unweighted = new Set<string>();
    for (let i = 0; i < 4; i++) {
      unweighted.add(orderClusterCandidates({ clusterId: 'up_cluster', modelId: 'gpt-5', stickinessMode: 'none', quotaWeighting: false, candidates: [spent, open] })[0]!.upstream.id);
    }
    expect(unweighted).toEqual(new Set(['spent', 'open']));
  });
});
