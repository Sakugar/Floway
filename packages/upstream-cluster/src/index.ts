import { CLUSTER_DEFAULT_FLAGS } from './defaults.ts';
import { createClusterUpstream } from './upstream.ts';
import type { UpstreamModule } from '@floway-dev/upstream';

export const clusterUpstreamModule: UpstreamModule = {
  create: createClusterUpstream,
  defaultFlags: CLUSTER_DEFAULT_FLAGS,
};

export { CLUSTER_DEFAULT_FLAGS } from './defaults.ts';
export {
  assertClusterUpstreamRecord,
  parseClusterUpstreamConfig,
  type ClusterStickinessMode,
  type ClusterStickinessConfig,
  type ClusterUpstreamConfig,
  type ClusterUpstreamRecord,
} from './config.ts';
export {
  createClusterUpstream,
  clusterQuotaWeightingOf,
  clusterStickinessOf,
  type ClusterUpstream,
} from './upstream.ts';
export {
  computeTrafficShares,
  smoothWeights,
} from './weights.ts';
export {
  FAILURE_THRESHOLD,
  INITIAL_COOLDOWN_MS,
  MAX_COOLDOWN_MS,
  MAX_RETRY_AFTER_COOLDOWN_MS,
  getClusterMemberCooldownState,
  isClusterMemberCooling,
  listClusterMemberCooldowns,
  type ClusterMemberCooldownState,
  recordClusterMemberFailure,
  recordClusterMemberSuccess,
  resetClusterCooldown,
  setClusterCooldownClock,
} from './cooldown.ts';
