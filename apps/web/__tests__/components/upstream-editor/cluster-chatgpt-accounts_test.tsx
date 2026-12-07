import { screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { ListedUpstreamRecord, UpstreamRecord } from '../../../src/api/types';
import { ClusterChatGPTAccounts } from '../../../src/components/upstream-editor/cluster-chatgpt-accounts';
import { i18n, setLanguage } from '../../../src/i18n';
import { upstreamRecord } from '../../api/upstream-fixture';
import { stubLocalStorage } from '../../local-storage-stub';
import { renderInApp } from '../../render';
import { primeDefaultSession } from '../../test-session';

stubLocalStorage();
beforeEach(() => primeDefaultSession());
afterEach(async () => { vi.unstubAllGlobals(); await setLanguage('en'); });

const cluster = upstreamRecord('up_pool', {
  kind: 'cluster',
  name: 'Pool',
  member_ids: ['m1'],
  config: { stickiness: { mode: 'session' }, quotaWeighting: false },
  state: null,
}) as Extract<UpstreamRecord, { kind: 'cluster' }>;

const member = {
  ...upstreamRecord('m1', {
    name: 'Account One',
    kind: 'chatgpt',
    cluster_id: 'up_pool',
    cluster_weight: 100,
    config: { accounts: [{ email: 'one@example.com', chatgptAccountId: 'acc1', chatgptUserId: 'u1', planType: 'plus' }] },
    state: { accounts: [{ chatgptAccountId: 'acc1', state: 'active', state_updated_at: '2026-11-01T00:00:00Z', refresh_token_set: true, accessToken: null }] },
  }),
  chatgpt_quota: null,
  audit: true,
  editLevel: 'full',
  modelUse: true,
  reorderGroup: null,
} as unknown as ListedUpstreamRecord;

const overview = (url: URL) => {
  const hour = new Date().toISOString().slice(0, 13);
  return {
    cursor: 'c', reset: true, start: url.searchParams.get('start'), end: url.searchParams.get('end'),
    buckets: [{
      bucket: hour, start: hour, end: hour,
      axes: { none: [], model: [], upstream: [{ group: 'upstream:m1', requests: 3, metrics: [{ metric: 'input_tokens', quantity: '12345678' }], cost: '0.5' }], userId: [], keyId: [] },
      dimensionValues: { models: [], upstreams: ['upstream:m1'], userIds: [], keyIds: [] },
    }],
    scope: { actorId: 1, ownedKeyIds: [], visibility: 'all' },
    metadataVisibility: { complete: true, userIds: [], upstreamIds: ['m1'] },
    users: [], upstreams: [{ id: 'm1', name: 'Account One', hue: 210 }], keys: [],
  };
};

const render = () => renderInApp(<RouterProvider router={createMemoryRouter([
  { path: '/', element: <ClusterChatGPTAccounts cluster={cluster} members={[member]} readOnly={false} /> },
])} />);

it('shows each account with its card and seven days of usage, filtered to the members', async () => {
  const requests: URL[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    requests.push(url);
    if (url.pathname === '/api/token-usage/overview') return Response.json(overview(url));
    throw new Error(`Unexpected request: ${url.pathname}`);
  }));
  render();
  expect(screen.getByText('Account One')).toBeDefined();
  await waitFor(() => expect(screen.getByText(/3 requests/)).toBeDefined());
  expect(requests[0]!.searchParams.getAll('filter_upstream')).toEqual(['upstream:m1']);
  expect(screen.getByRole('button', { name: i18n.t('upstreams.editor.cluster.chatgpt.import') })).toBeDefined();
});

it('says the usage could not be read instead of showing it as loading', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'boom' }, { status: 500 })));
  render();
  expect(await screen.findByText(i18n.t('upstreams.editor.cluster.chatgpt.usageUnavailable'))).toBeDefined();
});
