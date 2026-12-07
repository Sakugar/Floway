import { redirect } from 'react-router';

import type { Route } from './+types/dashboard-providers-upstreams-edit';
import { requireDashboardUser } from './guards';
import { revalidateOnPathnameChange } from './revalidation';
import { api, callApi } from '../api/client';
import { loadEditorAux } from '../components/upstream-editor/data';
import { UpstreamEditorPage } from '../components/upstream-editor/page';
import { dashboardWorkspaceHandle } from '../lib/dashboard-route-handle';

export const handle = dashboardWorkspaceHandle;

export async function clientLoader({ params }: Route.ClientLoaderArgs) {
  await requireDashboardUser();
  const recordResult = await callApi(() => api.api.upstreams[':id'].$get({ param: { id: params.id } }));
  if (recordResult.error?.status === 404) {
    throw redirect('/dashboard/providers/upstreams?missing=1');
  }
  if (recordResult.error) throw new Error(recordResult.error.message);
  if (recordResult.data.editLevel === 'off' && !recordResult.data.audit) throw redirect('/dashboard/providers/upstreams');

  const record = recordResult.data;
  const [aux, upstreamsResult, memberCooldowns] = await Promise.all([
    loadEditorAux(params.id),
    callApi(() => api.api.upstreams.$get()),
    record.kind === 'cluster'
      ? callApi(() => api.api.upstreams[':id'].members.cooldown.$get({ param: { id: params.id } }))
      : Promise.resolve(null),
  ]);
  if (upstreamsResult.error) throw new Error(upstreamsResult.error.message);
  if (memberCooldowns?.error) throw new Error(memberCooldowns.error.message);

  const allUpstreams = upstreamsResult.data;
  let members;
  let availableUpstreams;
  let availableClusters;
  let parentCluster;

  if (record.kind === 'cluster') {
    const memberMap = new Map(allUpstreams.map(u => [u.id, u]));
    members = record.member_ids.map(id => memberMap.get(id)).filter(u => u !== undefined);
    availableUpstreams = allUpstreams.filter(u => u.cluster_id === null && u.kind !== 'cluster');
  } else if (record.cluster_id !== null) {
    parentCluster = allUpstreams.find(u => u.id === record.cluster_id) ?? null;
  } else {
    availableClusters = allUpstreams.filter(u => u.kind === 'cluster');
  }

  return {
    ...aux,
    audit: record.audit,
    editLevel: record.editLevel,
    record,
    discovered: record.cachedModels,
    ...(memberCooldowns === null ? {} : { memberCooldowns: memberCooldowns.data.members }),
    ...(members === undefined ? {} : { members }),
    ...(availableUpstreams === undefined ? {} : { availableUpstreams }),
    ...(availableClusters === undefined ? {} : { availableClusters }),
    ...(parentCluster === undefined ? {} : { parentCluster }),
    mode: 'edit' as const,
  };
}

export const shouldRevalidate = revalidateOnPathnameChange;

export default function DashboardProvidersUpstreamsEdit({ loaderData }: Route.ComponentProps) {
  return <UpstreamEditorPage data={loaderData} />;
}
