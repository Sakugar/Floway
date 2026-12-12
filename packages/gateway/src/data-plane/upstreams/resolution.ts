import { isEqual, uniqWith } from 'es-toolkit';

import { orderClusterCandidates } from './cluster-order.ts';
import '../../upstreams/registry.ts';
import { createAccessResolver } from '../../access-control/resolution.ts';
import { getRepo } from '../../repo/index.ts';
import type { ModelAliasRecord, Repo, ResolvedClusterMeta, ResolvedUpstreamModelMatch, StoredUpstreamRecord, User } from '../../repo/types.ts';
import type { AliasRules, ModelKind } from '@floway-dev/protocols/common';
import { toUpstreamSnapshot, upstreamRegistry, type QuotaWindow, type UpstreamModel, type UpstreamSnapshot } from '@floway-dev/upstream';
import { isClusterMemberCooling } from '@floway-dev/upstream-cluster';

export interface GatewayModelCandidate {
  readonly upstream: UpstreamSnapshot;
  readonly model: UpstreamModel;
  readonly cluster?: { readonly id: string; readonly name: string } | undefined;
  readonly quotaWindows?: readonly QuotaWindow[] | undefined;
  readonly rules?: AliasRules;
}

export interface EnumerateModelCandidatesInput {
  readonly subject: User;
  // null = unrestricted; empty list = no upstreams visible. Acts strictly as
  // an allow-list without affecting global routing order (D004).
  readonly upstreamIds: readonly string[] | null;
  readonly model: string;
  readonly kind: ModelKind;
  // Optional in-memory session key for cluster HRW stickiness (never logged).
  readonly sessionKey?: string | undefined;
  readonly repo?: Repo;
}

const shuffled = <T>(items: readonly T[]): T[] => {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
};

const orderAliasTargets = (alias: ModelAliasRecord): readonly ModelAliasRecord['targets'][number][] => {
  if (alias.selection === 'first-available') return alias.targets;
  return shuffled(alias.targets);
};

interface CandidateGroup {
  readonly cluster?: ResolvedClusterMeta | undefined;
  readonly entries: Array<{ readonly candidate: GatewayModelCandidate; readonly weight: number }>;
}

// Build candidates for one concrete inbound model id from pre-resolved,
// Model.Use-authorized matches. Top-level upstreams strictly keep global
// `sort_order` (D004); members within a cluster are filtered by per-model
// cooldown and ordered by HRW stickiness or smooth weighted round-robin (D015/D032).
const buildTargetCandidates = (
  matches: readonly ResolvedUpstreamModelMatch[],
  targetModelId: string,
  kind: ModelKind,
  sessionKey: string | undefined,
  snapshotFor: (upstream: StoredUpstreamRecord, cluster?: ResolvedClusterMeta) => UpstreamSnapshot,
  quotaWindowsFor: (upstream: StoredUpstreamRecord) => readonly QuotaWindow[] | undefined,
): { readonly candidates: readonly GatewayModelCandidate[]; readonly sawModel: boolean } => {
  if (matches.length === 0) return { candidates: [], sawModel: false };

  const groupsByKey = new Map<string, CandidateGroup>();
  const groupOrder: CandidateGroup[] = [];
  let sawModel = false;

  for (const match of matches) {
    sawModel = true;
    if (match.model.kind !== kind) continue;
    const upstream = snapshotFor(match.upstream, match.cluster);
    const quotaWindows = quotaWindowsFor(match.upstream);
    const candidate: GatewayModelCandidate = {
      upstream,
      model: match.model,
      ...(match.cluster !== undefined ? { cluster: { id: match.cluster.id, name: match.cluster.name } } : {}),
      ...(quotaWindows !== undefined ? { quotaWindows } : {}),
    };
    const groupKey = match.cluster?.id ?? upstream.id;
    let group = groupsByKey.get(groupKey);
    if (group === undefined) {
      group = { cluster: match.cluster, entries: [] };
      groupsByKey.set(groupKey, group);
      groupOrder.push(group);
    }
    group.entries.push({ candidate, weight: match.upstream.clusterWeight ?? 100 });
  }

  const ordered: GatewayModelCandidate[] = [];
  for (const group of groupOrder) {
    if (group.cluster === undefined || group.entries.length <= 1) {
      for (const entry of group.entries) ordered.push(entry.candidate);
      continue;
    }
    const clusterId = group.cluster.id;
    const nonCooling = group.entries.filter(entry =>
      !isClusterMemberCooling(clusterId, entry.candidate.upstream.id, entry.candidate.model.id));
    const eligible = nonCooling.length > 0 ? nonCooling : group.entries;
    if (eligible.length <= 1) {
      ordered.push(eligible[0]!.candidate);
      continue;
    }
    ordered.push(...orderClusterCandidates({
      clusterId,
      modelId: targetModelId,
      stickinessMode: group.cluster.config.stickiness.mode,
      quotaWeighting: group.cluster.config.quotaWeighting,
      sessionKey,
      candidates: eligible.map(entry => entry.candidate),
      weights: eligible.map(entry => entry.weight),
    }));
  }

  return { candidates: ordered, sawModel };
};

// Pure catalog candidate discovery: resolves alias targets, upstream models,
// and caller Model.Use grants without performing any proxy catalog loads or
// fetcher construction.
export const enumerateModelCandidates = async ({
  subject,
  upstreamIds,
  model,
  kind,
  sessionKey,
  repo = getRepo(),
}: EnumerateModelCandidatesInput): Promise<{
  readonly candidates: readonly GatewayModelCandidate[];
  readonly sawModel: boolean;
}> => {
  if (upstreamIds !== null && upstreamIds.length === 0) {
    return { candidates: [], sawModel: false };
  }
  const [alias, directMatches, subjectGroupIds] = await Promise.all([
    repo.modelAliases.getByName(model),
    repo.upstreamModels.resolve({ modelIds: [model], upstreamIds }),
    subject.isAdmin ? Promise.resolve(null) : repo.groups.listIdsByUserId(subject.id),
  ]);

  const orderedTargets = alias === null ? null : orderAliasTargets(alias);
  if (orderedTargets === null && directMatches.length === 0) {
    return { candidates: [], sawModel: false };
  }

  const targetModelIds = orderedTargets === null
    ? null
    : [...new Set(orderedTargets.map(target => target.target_model_id))];

  const [rawMatches, accessRecords] = await Promise.all([
    targetModelIds === null
      ? Promise.resolve(directMatches)
      : repo.upstreamModels.resolve({ modelIds: targetModelIds, upstreamIds }),
    subjectGroupIds === null
      ? Promise.resolve(null)
      : repo.accessRecords.listByPrincipals([
          { kind: 'user' as const, id: subject.id },
          ...subjectGroupIds.map(id => ({ kind: 'group' as const, id })),
        ]),
  ]);
  if (rawMatches.length === 0) {
    return { candidates: [], sawModel: false };
  }

  let permittedMatches: readonly ResolvedUpstreamModelMatch[];
  if (accessRecords === null) {
    permittedMatches = rawMatches;
  } else {
    const resolver = createAccessResolver(accessRecords);
    const evaluation = { targetGroups: new Set<number>(), subjectUserId: subject.id };
    const requirement = { permission: 'Model.Use' as const };
    const allowedByKey = new Map<string, boolean>();
    permittedMatches = rawMatches.filter(match => {
      // Cluster members inherit Model.Use strictly from their parent cluster (D032 §5).
      const authUpstreamId = match.cluster?.id ?? match.upstream.id;
      const key = `${authUpstreamId}\0${match.matchedInputId}`;
      let allowed = allowedByKey.get(key);
      if (allowed === undefined) {
        allowed = resolver.satisfies(
          { kind: 'upstreamModel', upstreamId: authUpstreamId, model: { kind: 'exact', value: match.matchedInputId } },
          requirement,
          evaluation,
        );
        allowedByKey.set(key, allowed);
      }
      return allowed;
    });
  }
  if (permittedMatches.length === 0) {
    return { candidates: [], sawModel: false };
  }

  const snapshotCache = new Map<string, UpstreamSnapshot>();
  const snapshotFor = (record: StoredUpstreamRecord, cluster?: ResolvedClusterMeta): UpstreamSnapshot => {
    const cacheKey = `${record.id}\0${cluster?.id ?? ''}`;
    let snapshot = snapshotCache.get(cacheKey);
    if (snapshot === undefined) {
      const base = toUpstreamSnapshot(record);
      snapshot = cluster !== undefined
        ? { ...base, cluster: { id: cluster.id, name: cluster.name } }
        : base;
      snapshotCache.set(cacheKey, snapshot);
    }
    return snapshot;
  };

  const quotaWindowsCache = new Map<string, readonly QuotaWindow[] | undefined>();
  const quotaWindowsFor = (record: StoredUpstreamRecord): readonly QuotaWindow[] | undefined => {
    if (quotaWindowsCache.has(record.id)) return quotaWindowsCache.get(record.id);
    const windows = upstreamRegistry.get(record.kind).quotaWindows?.(record);
    quotaWindowsCache.set(record.id, windows);
    return windows;
  };

  if (orderedTargets === null) {
    return buildTargetCandidates(permittedMatches, model, kind, sessionKey, snapshotFor, quotaWindowsFor);
  }

  const matchesByInputId = new Map<string, ResolvedUpstreamModelMatch[]>();
  for (const match of permittedMatches) {
    let list = matchesByInputId.get(match.matchedInputId);
    if (list === undefined) {
      list = [];
      matchesByInputId.set(match.matchedInputId, list);
    }
    list.push(match);
  }

  let sawModel = false;
  const flat: GatewayModelCandidate[] = [];
  for (const target of orderedTargets) {
    const targetMatches = matchesByInputId.get(target.target_model_id) ?? [];
    const result = buildTargetCandidates(targetMatches, target.target_model_id, kind, sessionKey, snapshotFor, quotaWindowsFor);
    if (result.sawModel) sawModel = true;
    for (const candidate of result.candidates) {
      flat.push({ ...candidate, rules: target.rules });
    }
  }
  const deduped = uniqWith(flat, (candidate, existing) =>
    candidate.model.id === existing.model.id
    && candidate.upstream.id === existing.upstream.id
    && candidate.cluster?.id === existing.cluster?.id
    && isEqual(candidate.rules, existing.rules));
  return { candidates: deduped, sawModel };
};
