import { CLUSTER_DEFAULT_FLAGS } from './defaults.ts';
import { upstreamRegistry, type UpstreamRegistration } from '@floway-dev/upstream';

export const clusterUpstreamRegistration: UpstreamRegistration = {
  kind: 'cluster',
  defaultFlags: CLUSTER_DEFAULT_FLAGS,
  pipelines: {},
  getModels: async () => [],
};

upstreamRegistry.register(clusterUpstreamRegistration);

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
