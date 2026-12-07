import { expect, test } from 'vitest';

import { upstreamLabel, upstreamTitle } from '../../src/lib/upstream-label';

test('a cluster member reads "Cluster › Member" and any other upstream its own name', () => {
  const cluster = { id: 'up_cluster', name: 'Pool' };
  expect(upstreamLabel({ name: 'ChatGPT A', cluster })).toBe('Pool › ChatGPT A');
  expect(upstreamLabel({ name: 'Direct', cluster: null })).toBe('Direct');
  expect(upstreamLabel({ name: 'Direct' })).toBe('Direct');
  expect(upstreamTitle({ id: 'up_a', kind: 'chatgpt', name: 'ChatGPT A', cluster })).toBe('chatgpt, up_a, Pool › ChatGPT A');
  expect(upstreamTitle({ id: 'up_b', kind: 'custom', name: 'Direct', cluster: null })).toBe('custom, up_b');
});
