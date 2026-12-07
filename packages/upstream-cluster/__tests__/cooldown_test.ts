import { afterEach, describe, expect, test } from 'vitest';

import {
  FAILURE_THRESHOLD,
  getClusterMemberCooldownState,
  INITIAL_COOLDOWN_MS,
  isClusterMemberCooling,
  listClusterMemberCooldowns,
  MAX_COOLDOWN_MS,
  MAX_RETRY_AFTER_COOLDOWN_MS,
  recordClusterMemberFailure,
  recordClusterMemberSuccess,
  resetClusterCooldown,
  setClusterCooldownClock,
} from '../src/cooldown.ts';

afterEach(() => {
  resetClusterCooldown();
  setClusterCooldownClock();
});

describe('cluster member cooldown', () => {
  test('cools a member after FAILURE_THRESHOLD consecutive failures and doubles on repeated failures up to MAX_COOLDOWN_MS', () => {
    let now = 1_000_000;
    setClusterCooldownClock(() => now);

    for (let i = 1; i < FAILURE_THRESHOLD; i++) {
      recordClusterMemberFailure('c1', 'm1', 'gpt-5');
      expect(isClusterMemberCooling('c1', 'm1', 'gpt-5')).toBe(false);
    }

    // Threshold reached: cools for INITIAL_COOLDOWN_MS.
    recordClusterMemberFailure('c1', 'm1', 'gpt-5');
    expect(isClusterMemberCooling('c1', 'm1', 'gpt-5')).toBe(true);
    expect(getClusterMemberCooldownState('c1', 'm1', 'gpt-5')).toEqual({
      consecutiveFailures: FAILURE_THRESHOLD,
      cooledUntil: now + INITIAL_COOLDOWN_MS,
      durationMs: INITIAL_COOLDOWN_MS,
    });

    // Other models on the same member remain uncooled.
    expect(isClusterMemberCooling('c1', 'm1', 'gpt-5-mini')).toBe(false);

    // After cooldown expires, another failure doubles duration.
    now += INITIAL_COOLDOWN_MS;
    expect(isClusterMemberCooling('c1', 'm1', 'gpt-5')).toBe(false);
    recordClusterMemberFailure('c1', 'm1', 'gpt-5');
    expect(getClusterMemberCooldownState('c1', 'm1', 'gpt-5')?.durationMs).toBe(INITIAL_COOLDOWN_MS * 2);

    // Repeated failures cap at MAX_COOLDOWN_MS.
    for (let i = 0; i < 8; i++) {
      now += MAX_COOLDOWN_MS;
      recordClusterMemberFailure('c1', 'm1', 'gpt-5');
    }
    expect(getClusterMemberCooldownState('c1', 'm1', 'gpt-5')?.durationMs).toBe(MAX_COOLDOWN_MS);

    // A single success clears the model's cooldown state.
    recordClusterMemberSuccess('c1', 'm1', 'gpt-5');
    expect(getClusterMemberCooldownState('c1', 'm1', 'gpt-5')).toBeUndefined();
    expect(isClusterMemberCooling('c1', 'm1', 'gpt-5')).toBe(false);
  });

  test('a future Retry-After timestamp cools immediately on the first failure and is clamped to MAX_RETRY_AFTER_COOLDOWN_MS', () => {
    const now = 2_000_000;
    setClusterCooldownClock(() => now);

    recordClusterMemberFailure('c1', 'm1', 'gpt-5', now + 120_000);
    expect(isClusterMemberCooling('c1', 'm1', 'gpt-5')).toBe(true);
    expect(getClusterMemberCooldownState('c1', 'm1', 'gpt-5')?.cooledUntil).toBe(now + 120_000);

    // Absurdly distant Retry-After is clamped.
    recordClusterMemberFailure('c1', 'm2', 'gpt-5', now + 10 * MAX_RETRY_AFTER_COOLDOWN_MS);
    expect(getClusterMemberCooldownState('c1', 'm2', 'gpt-5')?.cooledUntil).toBe(now + MAX_RETRY_AFTER_COOLDOWN_MS);
  });

  test('listClusterMemberCooldowns returns sorted entries scoped to the cluster and member', () => {
    const now = 3_000_000;
    setClusterCooldownClock(() => now);

    recordClusterMemberFailure('c1', 'm1', 'z-model', now + 10_000);
    recordClusterMemberFailure('c1', 'm1', 'a-model', now + 20_000);
    recordClusterMemberFailure('c1', 'm2', 'other-model', now + 30_000);
    recordClusterMemberFailure('c2', 'm1', 'other-cluster', now + 40_000);

    expect(listClusterMemberCooldowns('c1', 'm1').map(entry => entry.modelId)).toEqual(['a-model', 'z-model']);
  });
});
