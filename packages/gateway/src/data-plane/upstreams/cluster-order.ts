import { quotaWeightFactors } from './quota-weights.ts';
import type { GatewayModelCandidate } from './resolution.ts';
import {
  recordClusterMemberFailure,
  recordClusterMemberSuccess,
  smoothWeights,
  type ClusterStickinessMode,
} from '@floway-dev/upstream-cluster';

export { recordClusterMemberFailure, recordClusterMemberSuccess, smoothWeights };

const FNV_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;
const encoder = new TextEncoder();

export const fnv1a64 = (str: string): bigint => {
  let hash = FNV_OFFSET_BASIS;
  const bytes = encoder.encode(str);
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME) & MASK_64;
  }
  return hash;
};

export const hash64 = (str: string): bigint => {
  let x = fnv1a64(str);
  x ^= x >> 30n;
  x = (x * 0xbf58476d1ce4e5b9n) & MASK_64;
  x ^= x >> 27n;
  x = (x * 0x94d049bb133111ebn) & MASK_64;
  x ^= x >> 31n;
  return x & MASK_64;
};

export interface OrderClusterCandidatesArgs {
  readonly clusterId: string;
  readonly modelId: string;
  readonly stickinessMode: ClusterStickinessMode;
  readonly quotaWeighting: boolean;
  readonly sessionKey?: string | undefined;
  readonly candidates: readonly GatewayModelCandidate[];
  readonly weights?: readonly number[] | undefined;
}

const roundRobinScores = new Map<string, Map<string, number>>();

export const resetClusterRoundRobin = (): void => {
  roundRobinScores.clear();
};

const roundRobinOrder = (
  key: string,
  candidates: readonly GatewayModelCandidate[],
  effectiveWeights: readonly number[],
): GatewayModelCandidate[] => {
  const previous = roundRobinScores.get(key);
  const scores = new Map<string, number>();
  let total = 0;

  const entries = candidates.map((candidate, index) => {
    const memberId = candidate.upstream.id;
    const weight = effectiveWeights[index]!;
    const score = (previous?.get(memberId) ?? 0) + weight;
    scores.set(memberId, score);
    total += weight;
    return { candidate, memberId, score, index };
  });

  entries.sort((left, right) => right.score - left.score || left.index - right.index);
  const top = entries[0]!;
  scores.set(top.memberId, top.score - total);
  roundRobinScores.set(key, scores);
  return entries.map(entry => entry.candidate);
};

export const orderClusterCandidates = ({
  clusterId,
  modelId,
  stickinessMode,
  quotaWeighting,
  sessionKey,
  candidates,
  weights,
}: OrderClusterCandidatesArgs): GatewayModelCandidate[] => {
  if (candidates.length <= 1) return [...candidates];

  const rawWeights = weights ?? candidates.map(() => 100);
  const smoothed = smoothWeights(rawWeights);
  const effectiveWeights = quotaWeighting
    ? quotaWeightFactors(candidates, Date.now()).map((factor, index) => smoothed[index]! * factor)
    : smoothed;

  if (stickinessMode === 'session' && sessionKey !== undefined && sessionKey !== '') {
    const scored = candidates.map((candidate, index) => {
      const memberId = candidate.upstream.id;
      const weight = effectiveWeights[index]!;
      if (weight <= 0) return { candidate, memberId, score: Number.POSITIVE_INFINITY };
      const h = hash64(`${clusterId}${sessionKey}${memberId}`);
      const u = (Number(h >> 11n) + 0.5) / 9007199254740992;
      return { candidate, memberId, score: -Math.log(u) / weight };
    });
    scored.sort((left, right) => left.score - right.score || left.memberId.localeCompare(right.memberId));
    return scored.map(entry => entry.candidate);
  }

  return roundRobinOrder(`${clusterId}\u0000${modelId}`, candidates, effectiveWeights);
};
