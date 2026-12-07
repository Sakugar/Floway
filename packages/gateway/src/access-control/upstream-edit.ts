import { checkMany } from './check.ts';
import type { UpstreamEditLevel } from './types.ts';
import { getRepo } from '../repo/index.ts';
import type { User } from '../repo/types.ts';

export interface UpstreamAccess {
  audit: boolean;
  edit: UpstreamEditLevel;
}

// A cluster member's Upstream.Audit and Upstream.Edit resolve to its cluster's
// level. `grants: 'own'` reads the upstream's own grants instead, which only
// moving a member out needs: the member becomes a standalone upstream governed
// by those grants again.
export const resolveUpstreamAccesses = async (
  subject: User,
  upstreamIds: readonly string[],
  grants: 'effective' | 'own' = 'effective',
): Promise<Map<string, UpstreamAccess>> => {
  if (subject.isAdmin) return new Map(upstreamIds.map(upstreamId => [upstreamId, { audit: true, edit: 'full' }]));
  let targetIds: readonly string[] = upstreamIds;
  if (grants === 'effective' && upstreamIds.length > 0) {
    const metaById = new Map((await getRepo().upstreams.getMetaByIds(upstreamIds)).map(u => [u.id, u]));
    targetIds = upstreamIds.map(id => metaById.get(id)?.clusterId ?? id);
  }
  const allowed = await checkMany(subject, targetIds.flatMap(targetId => [
    { target: { kind: 'upstream' as const, upstreamId: targetId }, requirement: { permission: 'Upstream.Audit' as const } },
    { target: { kind: 'upstream' as const, upstreamId: targetId }, requirement: { permission: 'Upstream.Edit' as const, level: 'models' as const } },
    { target: { kind: 'upstream' as const, upstreamId: targetId }, requirement: { permission: 'Upstream.Edit' as const, level: 'full' as const } },
  ]));
  return new Map(upstreamIds.map((upstreamId, index) => [upstreamId, {
    audit: allowed[index * 3]!,
    edit: allowed[index * 3 + 2] ? 'full' : allowed[index * 3 + 1] ? 'models' : 'off',
  }]));
};

export const canViewUpstreams = async (subject: User): Promise<boolean> => {
  if (subject.isAdmin) return true;
  const upstreamIds = await getRepo().upstreams.listIds();
  const accesses = await resolveUpstreamAccesses(subject, upstreamIds);
  return [...accesses.values()].some(access => access.audit || access.edit !== 'off');
};

export const resolveUpstreamEditLevel = async (
  subject: User,
  upstreamId: string,
  grants: 'effective' | 'own' = 'effective',
): Promise<UpstreamEditLevel> =>
  (await resolveUpstreamAccesses(subject, [upstreamId], grants)).get(upstreamId)!.edit;

export const fullUpstreamActionError = async (
  subject: User,
  upstreamId: string,
): Promise<{ status: 403 | 404; error: string } | null> => {
  if (upstreamId === '') {
    return subject.isAdmin ? null : { status: 403, error: 'Creating upstream credentials requires administrator privileges' };
  }
  const [editLevel, metas] = await Promise.all([
    resolveUpstreamEditLevel(subject, upstreamId),
    getRepo().upstreams.getMetaByIds([upstreamId]),
  ]);
  return editLevel === 'full' && metas.length > 0
    ? null
    : { status: 404, error: 'Upstream not found' };
};
