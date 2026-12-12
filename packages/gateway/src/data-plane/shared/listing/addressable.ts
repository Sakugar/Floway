// One enumeration of every inbound model id the gateway accepts — the union of
// the listed catalog surface and the addressable-but-not-listed surface
// contributed by `modelPrefix.addressable` alternates. Listing-side
// availability checks (alias helper, Codex catalog, control-plane DTO) read
// directly from the `upstream_models` table plus lightweight upstream metadata
// without loading `config_json` / `state_json` or instantiating `Provider`s.

import { createAccessResolver, type AccessResolver, type ModelUsePlan } from '../../../access-control/resolution.ts';
import type { AccessEvaluation } from '../../../access-control/types.ts';
import { getRepo } from '../../../repo/index.ts';
import type {
  CatalogUpstreamRow,
  ModelAliasRecord,
  Repo,
  ResolvedUpstreamModelMatch,
  UpstreamCatalogFilter,
  User,
} from '../../../repo/types.ts';
import {
  createCatalogAccumulator,
  distinctUpstreamsFromContributions,
  mergeIntoCatalog,
  sortByModelId,
  type CatalogAccumulator,
  type CatalogUpstreamMeta,
  type InternalModel,
  type ModelContribution,
} from '../../upstreams/catalog.ts';
import type { AddressableForm } from '@floway-dev/protocols/common';
import type { UpstreamModel } from '@floway-dev/upstream';

export interface AddressableIdEntry {
  // The inbound model id the data plane will accept verbatim.
  readonly id: string;
  // Absent on default-listed entries; `true` on entries only reachable through
  // `modelPrefix.addressable` alternates.
  readonly unlisted: true | undefined;
  // Real catalog row this id routes to, with union-merged endpoints across all
  // contributing upstreams.
  readonly model: InternalModel;
  // Every upstream that surfaces this addressable id, in enumeration order.
  readonly upstreams: readonly CatalogUpstreamMeta[];
  // Per-upstream raw UpstreamModel contributions (preserving multi-kind rows
  // on the same upstream) for downstream consumers such as Codex synthesis.
  readonly contributions: readonly ModelContribution[];
}

// Project the listed (real-catalog) `InternalModel`s out of an addressable
// surface — every listing caller wants this same slice to feed
// `mergeAliasesIntoModels`'s `realModels` arg.
export const listedRealModels = (entries: readonly AddressableIdEntry[]): readonly InternalModel[] =>
  entries.filter(entry => entry.unlisted === undefined).map(entry => entry.model);

const toUpstreamMeta = (row: Pick<CatalogUpstreamRow, 'id' | 'kind' | 'name' | 'hue'>): CatalogUpstreamMeta => ({
  id: row.id,
  kind: row.kind,
  name: row.name,
  hue: row.hue,
});

const surfaceUpstreamModel = (
  model: UpstreamModel,
  upstreamName: string,
  form: AddressableForm,
  publicId: string,
): UpstreamModel => form === 'prefixed'
  ? { ...model, id: publicId, display_name: `${upstreamName}: ${model.display_name ?? model.id}` }
  : model;

const finalizeCatalogEntries = (
  acc: CatalogAccumulator,
  listedIds: ReadonlySet<string>,
): AddressableIdEntry[] => {
  const entries: AddressableIdEntry[] = [];
  for (const [id, model] of acc.byId) {
    const contributions = acc.contributionsById.get(id)!;
    entries.push({
      id,
      unlisted: listedIds.has(id) ? undefined : true,
      model,
      upstreams: distinctUpstreamsFromContributions(contributions),
      contributions,
    });
  }
  return sortByModelId(entries, entry => entry.id);
};

interface ModelUseAuthContext {
  readonly resolver: AccessResolver;
  readonly plan: ModelUsePlan;
  readonly evaluation: AccessEvaluation;
}

const catalogFilterForModelUse = (
  upstreamFilter: readonly string[] | null,
  plan: ModelUsePlan,
): UpstreamCatalogFilter | null => {
  if (!plan.globalAllowed) {
    if (upstreamFilter === null) {
      return { include: [...plan.candidateUpstreamIds] };
    }
    return {
      include: upstreamFilter.filter(id => plan.candidateUpstreamIds.has(id)),
    };
  }
  if (upstreamFilter !== null) {
    return {
      include: upstreamFilter.filter(id => !plan.deniedUpstreamIds.has(id)),
    };
  }
  if (plan.deniedUpstreamIds.size === 0) return null;
  return { exclude: [...plan.deniedUpstreamIds] };
};

// Within a cluster, the highest-weight member (tie-breaking by smallest id)
// supplies metadata when multiple members surface the same public model id.
const orderClusterMembersForCatalog = <T extends { readonly id: string; readonly clusterWeight: number | null }>(
  members: readonly T[],
): T[] => [...members].sort((left, right) => (
  (right.clusterWeight ?? 100) - (left.clusterWeight ?? 100) || left.id.localeCompare(right.id)
));

const assembleAddressableEntries = (
  upstreams: readonly CatalogUpstreamRow[],
  modelsByUpstream: ReadonlyMap<string, readonly UpstreamModel[]>,
  auth: ModelUseAuthContext | null,
): AddressableIdEntry[] => {
  const acc = createCatalogAccumulator();
  const listedIds = new Set<string>();
  const requirement = { permission: 'Model.Use' as const };
  const allowedByClusterAndModel = new Map<string, boolean>();

  // Expand contiguous cluster slices in weight-descending order while
  // preserving global order across top-level upstreams and clusters.
  const orderedUpstreams: CatalogUpstreamRow[] = [];
  for (let i = 0; i < upstreams.length;) {
    const current = upstreams[i]!;
    if (current.cluster === undefined) {
      orderedUpstreams.push(current);
      i++;
      continue;
    }
    const clusterId = current.cluster.id;
    let end = i + 1;
    while (end < upstreams.length && upstreams[end]!.cluster?.id === clusterId) end++;
    orderedUpstreams.push(...orderClusterMembersForCatalog(upstreams.slice(i, end)));
    i = end;
  }

  for (const upstream of orderedUpstreams) {
    const effectiveId = upstream.cluster?.id ?? upstream.id;
    const hasModelRules = auth?.plan.upstreamsWithModelRules.has(effectiveId) ?? false;
    const meta: CatalogUpstreamMeta = upstream.cluster !== undefined
      ? { id: upstream.cluster.id, kind: 'cluster', name: upstream.cluster.name, hue: upstream.cluster.hue }
      : toUpstreamMeta(upstream);
    const cfg = upstream.modelPrefix;
    const forms = cfg === null ? (['unprefixed'] as const) : cfg.addressable;

    for (const upstreamModel of modelsByUpstream.get(upstream.id) ?? []) {
      for (const form of forms) {
        const publicId = form === 'prefixed' ? `${cfg!.prefix}${upstreamModel.id}` : upstreamModel.id;
        if (hasModelRules) {
          const authKey = `${effectiveId}\0${publicId}`;
          let allowed = allowedByClusterAndModel.get(authKey);
          if (allowed === undefined) {
            allowed = auth!.resolver.satisfies(
              { kind: 'upstreamModel', upstreamId: effectiveId, model: { kind: 'exact', value: publicId } },
              requirement,
              auth!.evaluation,
            );
            allowedByClusterAndModel.set(authKey, allowed);
          }
          if (!allowed) continue;
        }
        if (cfg === null || cfg.listed.includes(form)) listedIds.add(publicId);
        mergeIntoCatalog(acc, meta, surfaceUpstreamModel(upstreamModel, upstream.name, form, publicId), publicId);
      }
    }
  }

  return finalizeCatalogEntries(acc, listedIds);
};

const assembleResolvedMatches = (
  matches: readonly ResolvedUpstreamModelMatch[],
): AddressableIdEntry[] => {
  if (matches.length === 0) return [];
  const acc = createCatalogAccumulator();
  const listedIds = new Set<string>();
  const orderedMatches: ResolvedUpstreamModelMatch[] = [];
  for (let i = 0; i < matches.length;) {
    const current = matches[i]!;
    if (current.cluster === undefined) {
      orderedMatches.push(current);
      i++;
      continue;
    }
    const clusterId = current.cluster.id;
    let end = i + 1;
    while (end < matches.length && matches[end]!.cluster?.id === clusterId) end++;
    orderedMatches.push(...matches.slice(i, end).toSorted((left, right) =>
      (right.upstream.clusterWeight ?? 100) - (left.upstream.clusterWeight ?? 100)
      || left.upstream.id.localeCompare(right.upstream.id)));
    i = end;
  }
  for (const match of orderedMatches) {
    const publicId = match.matchedInputId;
    const cfg = match.upstream.modelPrefix;
    if (cfg === null || cfg.listed.includes(match.matchedForm)) {
      listedIds.add(publicId);
    }
    const meta: CatalogUpstreamMeta = match.cluster !== undefined
      ? { id: match.cluster.id, kind: 'cluster', name: match.cluster.name, hue: match.cluster.hue }
      : toUpstreamMeta(match.upstream);
    mergeIntoCatalog(
      acc,
      meta,
      surfaceUpstreamModel(match.model, match.upstream.name, match.matchedForm, publicId),
      publicId,
    );
  }
  return finalizeCatalogEntries(acc, listedIds);
};

const collectVisibleAliasTargetIds = (aliases: readonly ModelAliasRecord[]): string[] => {
  const ids = new Set<string>();
  for (const alias of aliases) {
    if (!alias.visibleInModelsList) continue;
    for (const target of alias.targets) {
      if (target.target_model_id) ids.add(target.target_model_id);
    }
  }
  return [...ids];
};

export type AddressableCatalogRepo = Pick<Repo, 'upstreamModels' | 'groups' | 'accessRecords'>;

const loadSubjectAccessResolver = async (
  subject: User,
  repo: Pick<Repo, 'groups' | 'accessRecords'>,
): Promise<AccessResolver> => {
  const subjectGroupIds = await repo.groups.listIdsByUserId(subject.id);
  const principals = [
    { kind: 'user' as const, id: subject.id },
    ...subjectGroupIds.map(id => ({ kind: 'group' as const, id })),
  ];
  const records = await repo.accessRecords.listByPrincipals(principals);
  return createAccessResolver(records);
};

// Load both caller-scoped and gateway-wide addressable surfaces needed for
// listing and alias synthesis.
//
// - Unrestricted admin: one full `listCatalog(null)` serves both surfaces.
// - Scoped or filtered caller: pre-prune candidate upstreams from the subject's
//   `Model.Use` rules before querying `upstream_models`, filter in-place during
//   assembly, and fetch gateway-wide metadata solely for visible alias targets
//   via indexed `resolve()`.
export const loadAddressableSurfaces = async (
  subject: User,
  upstreamFilter: readonly string[] | null,
  aliasesPromise: Promise<ModelAliasRecord[]> = Promise.resolve([]),
  repo: AddressableCatalogRepo = getRepo(),
): Promise<{
  readonly callerAddressable: readonly AddressableIdEntry[];
  readonly gatewayAddressable: readonly AddressableIdEntry[];
  readonly aliases: ModelAliasRecord[];
}> => {
  if (subject.isAdmin && upstreamFilter === null) {
    const [{ upstreams, modelsByUpstream }, aliases] = await Promise.all([
      repo.upstreamModels.listCatalog(null),
      aliasesPromise,
    ]);
    const entries = assembleAddressableEntries(upstreams, modelsByUpstream, null);
    return { callerAddressable: entries, gatewayAddressable: entries, aliases };
  }

  if (upstreamFilter !== null && upstreamFilter.length === 0) {
    const aliases = await aliasesPromise;
    return { callerAddressable: [], gatewayAddressable: [], aliases };
  }

  if (subject.isAdmin) {
    const [{ upstreams, modelsByUpstream }, { aliases, resolvedAliasTargets }] = await Promise.all([
      repo.upstreamModels.listCatalog({
        include: upstreamFilter!,
      }),
      aliasesPromise.then(async aliases => {
        const aliasTargetIds = collectVisibleAliasTargetIds(aliases);
        const resolvedAliasTargets = aliasTargetIds.length > 0
          ? await repo.upstreamModels.resolve({ modelIds: aliasTargetIds, upstreamIds: null })
          : [];
        return { aliases, resolvedAliasTargets };
      }),
    ]);
    return {
      callerAddressable: assembleAddressableEntries(upstreams, modelsByUpstream, null),
      gatewayAddressable: assembleResolvedMatches(resolvedAliasTargets),
      aliases,
    };
  }

  const [resolver, aliases] = await Promise.all([
    loadSubjectAccessResolver(subject, repo),
    aliasesPromise,
  ]);
  const evaluation: AccessEvaluation = { targetGroups: new Set<number>(), subjectUserId: subject.id };
  const plan = resolver.planModelUse(evaluation);
  const filter = catalogFilterForModelUse(upstreamFilter, plan);
  if (filter?.include?.length === 0) {
    return { callerAddressable: [], gatewayAddressable: [], aliases };
  }

  const aliasTargetIds = collectVisibleAliasTargetIds(aliases);
  const [{ upstreams, modelsByUpstream }, resolvedAliasTargets] = await Promise.all([
    repo.upstreamModels.listCatalog(filter),
    aliasTargetIds.length > 0
      ? repo.upstreamModels.resolve({ modelIds: aliasTargetIds, upstreamIds: null })
      : Promise.resolve([]),
  ]);

  return {
    callerAddressable: assembleAddressableEntries(upstreams, modelsByUpstream, { resolver, plan, evaluation }),
    gatewayAddressable: assembleResolvedMatches(resolvedAliasTargets),
    aliases,
  };
};
