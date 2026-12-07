import { assertClusterUpstreamRecord, type ClusterStickinessConfig } from './config.ts';
import type {
  Upstream,
  UpstreamInstance,
  UpstreamRecord,
} from '@floway-dev/upstream';

export interface ClusterUpstream extends Upstream {
  readonly kind: 'cluster';
  readonly stickiness: ClusterStickinessConfig;
  readonly quotaWeighting: boolean;
}

export const createClusterUpstream = (record: UpstreamRecord): ClusterUpstream => {
  const cluster = assertClusterUpstreamRecord(record);
  const directCallError = (): never => {
    throw new Error(`Cluster "${record.id}" cannot be invoked directly; routing resolves to individual member candidates`);
  };

  const instance: UpstreamInstance = {
    runScheduledTask: async () => {},
    getModels: async () => [],
    callAlphaSearch: directCallError,
    callOpenAICompletions: directCallError,
    callOpenAIChatCompletions: directCallError,
    callOpenAIResponses: directCallError,
    callAnthropicMessages: directCallError,
    callAnthropicMessagesCountTokens: directCallError,
    callGeminiGenerateContent: directCallError,
    callGeminiGenerateContentCountTokens: directCallError,
    callOpenAIEmbeddings: directCallError,
    callOpenAIImagesGenerations: directCallError,
    callOpenAIImagesEdits: directCallError,
    callOpenAIAudioTranscriptions: directCallError,
    callRerank: directCallError,
    callDecision: directCallError,
  };

  return {
    upstreamId: record.id,
    kind: 'cluster',
    name: record.name,
    inboundHeaderAllowlist: [],
    instance,
    stickiness: cluster.config.stickiness,
    quotaWeighting: cluster.config.quotaWeighting,
  };
};

export const clusterQuotaWeightingOf = (upstream: Upstream): boolean =>
  upstream.kind === 'cluster' && (upstream as ClusterUpstream).quotaWeighting;

export const clusterStickinessOf = (upstream: Upstream): ClusterStickinessConfig | undefined => {
  if (upstream.kind === 'cluster') {
    return (upstream as ClusterUpstream).stickiness;
  }
  return undefined;
};
