import type { UpstreamRecord } from '@floway-dev/upstream';

export type ClusterStickinessMode = 'session' | 'none';

export interface ClusterStickinessConfig {
  mode: ClusterStickinessMode;
}

export interface ClusterUpstreamConfig {
  stickiness: ClusterStickinessConfig;
  // Scale each member's weight by how fast it can spend its quota before
  // the quota refills. Off unless the operator turns it on.
  quotaWeighting: boolean;
}

export type ClusterUpstreamRecord = UpstreamRecord & {
  kind: 'cluster';
  config: ClusterUpstreamConfig;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseStickiness = (value: unknown): ClusterStickinessConfig => {
  if (value === undefined) return { mode: 'session' };
  if (!isRecord(value)) {
    throw new Error('Malformed cluster upstream config: stickiness must be an object');
  }
  if (value.mode !== 'session' && value.mode !== 'none') {
    throw new Error('Malformed cluster upstream config: stickiness.mode must be "session" or "none"');
  }
  return { mode: value.mode };
};

export const parseClusterUpstreamConfig = (value: unknown): ClusterUpstreamConfig => {
  if (!isRecord(value)) throw new Error('Malformed cluster upstream config: config must be an object');

  if (value.models !== undefined) {
    throw new Error('Cluster upstream cannot configure models; models are configured per member');
  }

  if (value.members !== undefined) {
    throw new Error('Malformed cluster upstream config: cluster config no longer accepts embedded members; members are stored as ordinary upstream rows');
  }

  const stickiness = parseStickiness(value.stickiness);
  if (value.quotaWeighting !== undefined && typeof value.quotaWeighting !== 'boolean') {
    throw new Error('Malformed cluster upstream config: quotaWeighting must be a boolean');
  }

  return {
    stickiness,
    quotaWeighting: value.quotaWeighting === true,
  };
};

export const assertClusterUpstreamRecord = (record: UpstreamRecord): ClusterUpstreamRecord => {
  if (record.kind !== 'cluster') throw new Error(`Expected cluster upstream record, got ${record.kind}`);
  if (record.flagOverrides !== undefined && Object.keys(record.flagOverrides).length > 0) {
    throw new Error('Cluster upstream cannot configure flagOverrides; flags are configured per member');
  }
  if (record.disabledPublicModelIds !== undefined && record.disabledPublicModelIds.length > 0) {
    throw new Error('Cluster upstream cannot configure disabledPublicModelIds; disabled models are configured per member');
  }
  if (record.modelPrefix !== null && record.modelPrefix !== undefined) {
    throw new Error('Cluster upstream cannot configure modelPrefix; model prefix is configured per member');
  }
  if (record.proxyFallbackList !== undefined && record.proxyFallbackList.length > 0) {
    throw new Error('Cluster upstream cannot configure proxyFallbackList; proxies are configured per member');
  }

  const config = parseClusterUpstreamConfig(record.config);

  return {
    ...record,
    kind: 'cluster',
    flagOverrides: {},
    disabledPublicModelIds: [],
    modelPrefix: null,
    proxyFallbackList: [],
    config,
  };
};
