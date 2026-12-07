import { fireEvent, screen, waitFor } from '@testing-library/react';
import { forwardRef, type PropsWithChildren } from 'react';
import { FormProvider, useForm } from 'react-hook-form';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ClusterMemberCooldown, ListedUpstreamRecord, UpstreamRecord } from '../../../src/api/types';
import { ClusterMembersWorkspace } from '../../../src/components/upstream-editor/cluster-member-table';
import { valuesFromRecord, type UpstreamEditorValues } from '../../../src/components/upstream-editor/data';
import { i18n } from '../../../src/i18n';
import { upstreamRecord } from '../../api/upstream-fixture';
import { stubMatchMedia } from '../../match-media-stub';
import { renderInApp } from '../../render';
import { primeDefaultSession } from '../../test-session';

const apiMocks = vi.hoisted(() => ({
  patch: vi.fn(),
  moveIn: vi.fn(),
  moveOut: vi.fn(),
  reorder: vi.fn(),
}));

vi.mock('../../../src/api/client', () => ({
  api: {
    api: {
      upstreams: {
        ':id': {
          $patch: apiMocks.patch,
          cluster: {
            $post: apiMocks.moveIn,
            $delete: apiMocks.moveOut,
          },
          members: {
            order: {
              $put: apiMocks.reorder,
            },
          },
        },
      },
    },
  },
  callApi: (operation: () => unknown) => operation(),
}));

vi.mock('../../../src/components/ui/scroll-area', () => ({
  ScrollArea: forwardRef<HTMLDivElement, PropsWithChildren>(({ children }, ref) => <div ref={ref}>{children}</div>),
}));

type ClusterRecord = Extract<UpstreamRecord, { kind: 'cluster' }>;

const memberRecord = (
  id: string,
  name: string,
  weight: number,
  kind: 'custom' | 'azure' = 'custom',
  models = 0,
): ListedUpstreamRecord => {
  if (kind === 'azure') {
    const base = upstreamRecord(id, {
      name,
      kind: 'azure',
      cluster_id: 'up_cluster',
      cluster_weight: weight,
      config: {
        endpoint: `https://${id}.openai.azure.com`,
        apiKey: '',
      },
      manual_models: [],
      state: null,
    });
    return {
      ...base,
      audit: true,
      editLevel: 'full',
      modelUse: true,
      reorderGroup: 'default',
    } as ListedUpstreamRecord;
  }
  const base = upstreamRecord(id, {
    name,
    kind: 'custom',
    cluster_id: 'up_cluster',
    cluster_weight: weight,
    config: {
      baseUrl: `https://${id}.example.com`,
      apiKey: '',
      endpoints: { openaiChatCompletions: {} },
      ingressHeadersRules: [],
      modelsFetch: { enabled: true, authStyle: 'bearer' },
    },
    manual_models: Array.from({ length: models }, (_, index) => ({
      upstreamModelId: `m${index}`,
      publicModelId: `m${index}`,
      kind: 'chat' as const,
      endpoints: { openaiChatCompletions: {} },
    })),
    state: null,
  });
  return {
    ...base,
    audit: true,
    editLevel: 'full',
    modelUse: true,
    reorderGroup: 'default',
  } as ListedUpstreamRecord;
};

const standaloneRecord = (id: string, name: string): ListedUpstreamRecord => ({
  ...upstreamRecord(id, {
    name,
    kind: 'custom',
    cluster_id: null,
    cluster_weight: null,
    enabled: true,
    sort_order: 1,
    created_at: '2026-10-01T00:00:00Z',
    updated_at: '2026-10-01T00:00:00Z',
    config: {
      baseUrl: `https://${id}.example.com`,
      apiKey: '',
      endpoints: { openaiChatCompletions: {} },
      ingressHeadersRules: [],
      modelsFetch: { enabled: true, authStyle: 'bearer' },
    },
    manual_models: [],
    state: null,
    flag_overrides: {},
    disabled_public_model_ids: [],
    proxy_fallback_list: [],
    model_prefix: null,
    hue: 150,
    usage_refresh_interval_minutes: 0,
    modelsCache: { fetchedAt: null, lastError: null, modelCount: 0 },
  }),
  audit: true,
  editLevel: 'full',
  modelUse: true,
  reorderGroup: 'default',
} as ListedUpstreamRecord);

const clusterRecord = upstreamRecord('up_cluster', {
  kind: 'cluster',
  name: 'Cluster',
  cluster_id: null,
  cluster_weight: null,
  member_ids: ['cm_a', 'cm_b'],
  config: { stickiness: { mode: 'session' }, quotaWeighting: false },
  state: null,
}) as ClusterRecord;

const renderTable = ({
  record = clusterRecord,
  members = [memberRecord('cm_a', 'Alpha', 3, 'custom', 2), memberRecord('cm_b', 'Beta', 1, 'azure', 0)],
  availableUpstreams = [standaloneRecord('up_stand', 'Standalone')],
  memberCooldowns = [] as ClusterMemberCooldown[],
} = {}) => {
  let values: (() => UpstreamEditorValues) | undefined;
  function Harness() {
    const form = useForm<UpstreamEditorValues>({ defaultValues: valuesFromRecord(record) });
    values = form.getValues;
    return (
      <FormProvider {...form}>
        <ClusterMembersWorkspace
          record={record}
          members={members}
          availableUpstreams={availableUpstreams}
          memberCooldowns={memberCooldowns}
        />
      </FormProvider>
    );
  }
  const router = createMemoryRouter([
    { path: '/editor', element: <Harness /> },
    { path: '/dashboard/providers/upstreams/new/:kind', element: <output data-testid="new-kind-page" /> },
    { path: '/dashboard/providers/upstreams/:id/copy', element: <output data-testid="copy-page" /> },
    { path: '/dashboard/providers/upstreams/:id', element: <output data-testid="upstream-page" /> },
  ], { initialEntries: ['/editor'] });
  renderInApp(<RouterProvider router={router} />);
  return { router, values: () => values!() };
};

describe('cluster member table', () => {
  beforeEach(() => {
    primeDefaultSession();
    vi.clearAllMocks();
    apiMocks.patch.mockResolvedValue({ data: {}, error: null });
    apiMocks.moveIn.mockResolvedValue({ data: {}, error: null });
    apiMocks.moveOut.mockResolvedValue({ data: {}, error: null });
    apiMocks.reorder.mockResolvedValue({ data: {}, error: null });
  });

  it('shows each member with its traffic share, kind badge, signals, and model count', () => {
    renderTable();
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows.map(row => row.textContent)).toEqual([
      expect.stringContaining('75.0%'),
      expect.stringContaining('25.0%'),
    ]);
    expect(rows[0]!.textContent).toContain('Alpha');
    expect(rows[1]!.textContent).toContain('Beta');
    expect(rows[0]!.textContent).toContain('Custom');
    expect(rows[1]!.textContent).toContain('Azure');
  });

  it('shows process-local cooldown and consecutive failure state', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-30T06:00:00.000Z'));
    try {
      renderTable({
        memberCooldowns: [
          {
            memberId: 'cm_a', models: [
              { modelId: 'gpt-5', consecutiveFailures: 3, cooledUntil: Date.now() + 30_000, durationMs: 30_000 },
              { modelId: 'gpt-5-mini', consecutiveFailures: 1, cooledUntil: Date.now() + 90_000, durationMs: 30_000 },
              { modelId: 'o3', consecutiveFailures: 2, cooledUntil: 0, durationMs: 30_000 },
            ],
          },
          { memberId: 'cm_b', models: [] },
        ],
      });

      expect(screen.getByText('Cooling down · ends in 2 minutes')).toBeDefined();
      expect(screen.getByText('gpt-5, gpt-5-mini · 3 consecutive failures')).toBeDefined();
      expect(screen.getByText('Available')).toBeDefined();
      expect(screen.queryByText('0 consecutive failures')).toBeNull();
      expect(screen.getByText(/reflects only this Floway serving process/)).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('updates member weight and enabled state via PATCH /api/upstreams/:id', async () => {
    renderTable();
    const weightInput = screen.getByRole('spinbutton', {
      name: i18n.t('upstreams.editor.cluster.memberWeightAria', { name: 'Beta' }),
    });
    fireEvent.change(weightInput, { target: { value: '5' } });
    await waitFor(() => expect(apiMocks.patch).toHaveBeenCalledWith(expect.objectContaining({
      param: { id: 'cm_b' },
      json: { cluster_weight: 5 },
    })));

    const switchBtn = screen.getByRole('switch', {
      name: i18n.t('upstreams.editor.cluster.memberEnabledAria', { name: 'Alpha' }),
    });
    fireEvent.click(switchBtn);
    await waitFor(() => expect(apiMocks.patch).toHaveBeenCalledWith(expect.objectContaining({
      param: { id: 'cm_a' },
      json: { enabled: false },
    })));
  });

  it('moves out a member via DELETE /api/upstreams/:id/cluster after confirmation', async () => {
    renderTable();
    fireEvent.click(screen.getByRole('button', {
      name: i18n.t('upstreams.editor.cluster.removeMemberNamed', { name: 'Alpha' }),
    }));
    fireEvent.click(await screen.findByRole('button', {
      name: i18n.t('upstreams.editor.cluster.removeMember.confirm'),
    }));
    await waitFor(() => expect(apiMocks.moveOut).toHaveBeenCalledWith(expect.objectContaining({
      param: { id: 'cm_a' },
    })));
  });

  it('moves in a standalone upstream via POST /api/upstreams/:id/cluster', async () => {
    renderTable();
    fireEvent.click(screen.getByRole('button', {
      name: i18n.t('upstreams.editor.cluster.addMember'),
    }));
    fireEvent.click(await screen.findByText(i18n.t('upstreams.editor.cluster.addMemberMoveIn')));

    expect(await screen.findByText(i18n.t('upstreams.editor.cluster.moveIn.title'))).toBeDefined();

    fireEvent.click(screen.getByRole('button', {
      name: i18n.t('upstreams.editor.cluster.moveIn.confirm'),
    }));

    await waitFor(() => expect(apiMocks.moveIn).toHaveBeenCalledWith(expect.objectContaining({
      param: { id: 'up_stand' },
      json: { cluster_id: 'up_cluster', weight: 100 },
    })));
  });

  it('navigates to create new upstream into cluster', async () => {
    const { router } = renderTable();
    fireEvent.click(screen.getByRole('button', {
      name: i18n.t('upstreams.editor.cluster.addMember'),
    }));

    const createItem = await screen.findByText(i18n.t('upstreams.editor.cluster.addMemberNew'));
    fireEvent.click(createItem);

    const customItem = await screen.findByRole('menuitem', {
      name: new RegExp(i18n.t('upstreams.kinds.custom.label')),
    });
    fireEvent.click(customItem);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/dashboard/providers/upstreams/new/custom');
      expect(router.state.location.search).toBe('?cluster_id=up_cluster');
    });
  });
});

describe('cluster member list at a narrow width', () => {
  stubMatchMedia(() => true);
  beforeEach(() => {
    primeDefaultSession();
    vi.clearAllMocks();
    apiMocks.patch.mockResolvedValue({ data: {}, error: null });
  });

  it('stacks each member with its labelled share and model count and keeps its controls', async () => {
    renderTable();
    expect(screen.queryByRole('table')).toBeNull();
    const items = screen.getAllByRole('listitem');
    expect(items.map(item => item.textContent)).toEqual([
      expect.stringContaining(`${i18n.t('upstreams.editor.cluster.memberColumns.share')} 75.0%`),
      expect.stringContaining(`${i18n.t('upstreams.editor.cluster.memberColumns.share')} 25.0%`),
    ]);
    expect(items[0]!.textContent).toContain(`${i18n.t('upstreams.editor.cluster.memberColumns.models')} 2`);

    fireEvent.change(screen.getByRole('spinbutton', {
      name: i18n.t('upstreams.editor.cluster.memberWeightAria', { name: 'Beta' }),
    }), { target: { value: '5' } });
    await waitFor(() => expect(apiMocks.patch).toHaveBeenCalledWith(expect.objectContaining({
      param: { id: 'cm_b' },
      json: { cluster_weight: 5 },
    })));
    expect(screen.getByRole('button', {
      name: i18n.t('upstreams.editor.cluster.removeMemberNamed', { name: 'Alpha' }),
    })).toBeTruthy();
  });
});
