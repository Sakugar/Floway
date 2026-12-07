export const INITIAL_COOLDOWN_MS = 30_000;
export const MAX_COOLDOWN_MS = 300_000;
export const FAILURE_THRESHOLD = 3;
// A vendor-stated retry time cools the member at once, but never longer than
// this: the date is the upstream's word, and an absurd one must not park a
// member for days.
export const MAX_RETRY_AFTER_COOLDOWN_MS = 3_600_000;

interface MemberCooldownState {
  consecutiveFailures: number;
  cooledUntil: number;
  durationMs: number;
}

// Keyed per model: a member that refuses one model (its quota for it, a model
// it no longer serves) keeps serving the others.
const cooldownKey = (clusterId: string, memberId: string, modelId: string): string => JSON.stringify([clusterId, memberId, modelId]);

const cooldownStates = new Map<string, MemberCooldownState>();

let nowClock: () => number = () => Date.now();

export const setClusterCooldownClock = (clock?: () => number): void => {
  nowClock = clock ?? (() => Date.now());
};

export const resetClusterCooldown = (): void => {
  cooldownStates.clear();
};

export const isClusterMemberCooling = (clusterId: string, memberId: string, modelId: string, now = nowClock()): boolean => {
  const state = cooldownStates.get(cooldownKey(clusterId, memberId, modelId));
  if (!state) return false;
  return now < state.cooledUntil;
};

export const recordClusterMemberSuccess = (clusterId: string, memberId: string, modelId: string): void => {
  cooldownStates.delete(cooldownKey(clusterId, memberId, modelId));
};

// `retryAt` is the instant a 429 told the client to come back; it cools the
// member until then straight away instead of waiting for the failure streak.
export const recordClusterMemberFailure = (clusterId: string, memberId: string, modelId: string, retryAt: number | null = null, now = nowClock()): void => {
  const key = cooldownKey(clusterId, memberId, modelId);
  const state = cooldownStates.get(key);
  if (retryAt !== null && retryAt > now) {
    const until = Math.min(retryAt, now + MAX_RETRY_AFTER_COOLDOWN_MS);
    cooldownStates.set(key, {
      consecutiveFailures: (state?.consecutiveFailures ?? 0) + 1,
      cooledUntil: Math.max(state?.cooledUntil ?? 0, until),
      durationMs: state?.durationMs ?? INITIAL_COOLDOWN_MS,
    });
    return;
  }
  if (!state) {
    if (FAILURE_THRESHOLD <= 1) {
      cooldownStates.set(key, {
        consecutiveFailures: 1,
        cooledUntil: now + INITIAL_COOLDOWN_MS,
        durationMs: INITIAL_COOLDOWN_MS,
      });
    } else {
      cooldownStates.set(key, {
        consecutiveFailures: 1,
        cooledUntil: 0,
        durationMs: INITIAL_COOLDOWN_MS,
      });
    }
    return;
  }

  state.consecutiveFailures++;
  if (state.consecutiveFailures < FAILURE_THRESHOLD) {
    return;
  }

  if (state.consecutiveFailures === FAILURE_THRESHOLD) {
    state.durationMs = INITIAL_COOLDOWN_MS;
    state.cooledUntil = now + state.durationMs;
    return;
  }

  // Consecutive failures > FAILURE_THRESHOLD:
  // Each failure after a cooldown ends doubles the duration, up to 5 min.
  state.durationMs = Math.min(state.durationMs * 2, MAX_COOLDOWN_MS);
  state.cooledUntil = now + state.durationMs;
};

export interface ClusterMemberCooldownState {
  readonly consecutiveFailures: number;
  readonly cooledUntil: number;
  readonly durationMs: number;
}

export const getClusterMemberCooldownState = (
  clusterId: string,
  memberId: string,
  modelId: string,
): ClusterMemberCooldownState | undefined => {
  const state = cooldownStates.get(cooldownKey(clusterId, memberId, modelId));
  return state ? { ...state } : undefined;
};

// Every model this member has a failure or cooldown on, for the dashboard.
export const listClusterMemberCooldowns = (
  clusterId: string,
  memberId: string,
): Array<ClusterMemberCooldownState & { readonly modelId: string }> => {
  const found: Array<ClusterMemberCooldownState & { readonly modelId: string }> = [];
  for (const [key, state] of cooldownStates) {
    const [cluster, member, modelId] = JSON.parse(key) as [string, string, string];
    if (cluster === clusterId && member === memberId) found.push({ modelId, ...state });
  }
  return found.sort((left, right) => left.modelId.localeCompare(right.modelId));
};
