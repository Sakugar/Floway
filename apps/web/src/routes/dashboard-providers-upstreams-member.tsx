import { redirect } from 'react-router';

import type { Route } from './+types/dashboard-providers-upstreams-member';
import { requireDashboardAdmin } from './guards';
import { revalidateOnPathnameChange } from './revalidation';
import { dashboardWorkspaceHandle } from '../lib/dashboard-route-handle';

export const handle = dashboardWorkspaceHandle;

// Redirect legacy cluster-member paths to the member's own upstream editor
// page, or back to the cluster page for a draft member.
export async function clientLoader({ params }: Route.ClientLoaderArgs) {
  await requireDashboardAdmin();
  if (params.memberId === 'new') {
    throw redirect(`/dashboard/providers/upstreams/${encodeURIComponent(params.id)}`);
  }
  throw redirect(`/dashboard/providers/upstreams/${encodeURIComponent(params.memberId)}`);
}

export const shouldRevalidate = revalidateOnPathnameChange;

export default function DashboardProvidersUpstreamsMember() {
  return null;
}
