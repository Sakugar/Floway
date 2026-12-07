import { isEqual, uniqWith } from 'es-toolkit';

import { orderClusterCandidates } from './cluster-order.ts';
import { createUpstream } from './registry.ts';
import { createAccessResolver } from '../../access-control/resolution.ts';
import { createPerRequestFetcher } from '../../dial/per-request.ts';
import { getRepo } from '../../repo/index.ts';
import type { ModelAliasRecord, ResolvedClusterMeta, ResolvedUpstreamModelMatch, StoredUpstreamRecord, User } from '../../repo/types.ts';
import type { ModelKind } from '@floway-dev/protocols/common';
import type { Fetcher, ModelCandidate, Upstream } from '@floway-dev/upstream';
import { isClusterMemberCooling } from '@floway-dev/upstream-cluster';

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
  readonly entries: Array<{ readonly candidate: ModelCandidate; readonly weight: number }>;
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
  upstreamFor: (upstream: StoredUpstreamRecord) => Upstream,
  fetcherFor: (upstreamId: string) => Fetcher,
): { readonly candidates: readonly ModelCandidate[]; readonly sawModel: boolean } => {
  if (matches.length === 0) return { candidates: [], sawModel: false };

  const groupsByKey = new Map<string, CandidateGroup>();
  const groupOrder: CandidateGroup[] = [];
  let sawModel = false;

  for (const match of matches) {
    sawModel = true;
    if (match.model.kind !== kind) continue;
    const upstream = upstreamFor(match.upstream);
    const candidate: ModelCandidate = {
      upstream,
      model: match.model,
      fetcher: fetcherFor(upstream.upstreamId),
      ...(match.cluster !== undefined ? { cluster: { id: match.cluster.id, name: match.cluster.name } } : {}),
    };
    const groupKey = match.cluster?.id ?? upstream.upstreamId;
    let group = groupsByKey.get(groupKey);
    if (group === undefined) {
      group = { cluster: match.cluster, entries: [] };
      groupsByKey.set(groupKey, group);
      groupOrder.push(group);
    }
    group.entries.push({ candidate, weight: match.upstream.clusterWeight ?? 100 });
  }

  const ordered: ModelCandidate[] = [];
  for (const group of groupOrder) {
    if (group.cluster === undefined || group.entries.length <= 1) {
      for (const entry of group.entries) ordered.push(entry.candidate);
      continue;
    }
    const clusterId = group.cluster.id;
    const nonCooling = group.entries.filter(entry =>
      !isClusterMemberCooling(clusterId, entry.candidate.upstream.upstreamId, entry.candidate.model.id));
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

// Per-request model resolution. Speculatively issues alias lookup, direct
// `upstream_models` resolution, and (for non-admin callers) group membership in
// one parallel RTT so direct hits pay 1 metadata RTT for admins and 2 for
// non-admins, plus an optional proxy-load RTT only when matched upstreams
// reference configured proxies. Only permitted, matched upstreams are
// instantiated as `Upstream`s.
export const enumerateModelCandidates = async ({
  subject, upstreamIds, model, kind, runtimeLocation, sessionKey,
}: {
  subject: User;
  // null = unrestricted; empty list = no upstreams visible. Acts strictly as
  // an allow-list without affecting global routing order (D004).
  upstreamIds: readonly string[] | null;
  model: string;
  kind: ModelKind;
  // Runtime location tag for this request — see GatewayCtx.runtimeLocation.
  // Threaded into the per-request fetcher so colo-scoped fallback entries
  // can be honoured at dial time.
  runtimeLocation: string;
  // Optional in-memory session key for cluster HRW stickiness (never logged).
  sessionKey?: string | undefined;
}): Promise<{
  readonly candidates: readonly ModelCandidate[];
  readonly sawModel: boolean;
}> => {
  if (upstreamIds !== null && upstreamIds.length === 0) {
    return { candidates: [], sawModel: false };
  }
  const repo = getRepo();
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

  const matchedUpstreamsById = new Map<string, StoredUpstreamRecord>();
  for (const match of permittedMatches) {
    if (match.model.kind === kind && !matchedUpstreamsById.has(match.upstream.id)) {
      matchedUpstreamsById.set(match.upstream.id, match.upstream);
    }
  }
  if (matchedUpstreamsById.size === 0) {
    return { candidates: [], sawModel: true };
  }

  const fetcherFor = await createPerRequestFetcher(runtimeLocation, [...matchedUpstreamsById.values()]);
  const upstreamCache = new Map<string, Upstream>();
  const upstreamFor = (record: StoredUpstreamRecord): Upstream => {
    let upstream = upstreamCache.get(record.id);
    if (upstream === undefined) {
      upstream = createUpstream(record);
      upstreamCache.set(record.id, upstream);
    }
    return upstream;
  };

  if (orderedTargets === null) {
    return buildTargetCandidates(permittedMatches, model, kind, sessionKey, upstreamFor, fetcherFor);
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
  const flat: ModelCandidate[] = [];
  for (const target of orderedTargets) {
    const targetMatches = matchesByInputId.get(target.target_model_id) ?? [];
    const result = buildTargetCandidates(targetMatches, target.target_model_id, kind, sessionKey, upstreamFor, fetcherFor);
    if (result.sawModel) sawModel = true;
    for (const candidate of result.candidates) {
      flat.push({ ...candidate, rules: target.rules });
    }
  }
  const deduped = uniqWith(flat, (candidate, existing) =>
    candidate.model.id === existing.model.id
    && candidate.upstream.upstreamId === existing.upstream.upstreamId
    && candidate.cluster?.id === existing.cluster?.id
    && isEqual(candidate.rules, existing.rules));
  return { candidates: deduped, sawModel };
};
