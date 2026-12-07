import { screen } from '@testing-library/react';
import { FormProvider, useForm } from 'react-hook-form';
import { describe, expect, it } from 'vitest';

import type { UpstreamRecord } from '../../../src/api/types';
import { valuesFromRecord, type UpstreamEditorValues } from '../../../src/components/upstream-editor/data';
import { UpstreamKindConfigSection } from '../../../src/components/upstream-editor/upstream-kind-config';
import { i18n } from '../../../src/i18n';
import { upstreamRecord } from '../../api/upstream-fixture';
import { renderInApp } from '../../render';

function makeClusterRecord(overrides: Partial<Extract<UpstreamRecord, { kind: 'cluster' }>> = {}): Extract<UpstreamRecord, { kind: 'cluster' }> {
  return upstreamRecord('up_cluster_test', {
    kind: 'cluster',
    name: 'Test Cluster',
    flag_overrides: {},
    disabled_public_model_ids: [],
    model_prefix: null,
    proxy_fallback_list: [],
    member_ids: ['cm_1'],
    config: {
      stickiness: { mode: 'session' },
      quotaWeighting: false,
    },
    state: null,
    ...overrides,
  }) as Extract<UpstreamRecord, { kind: 'cluster' }>;
}

function ConfigHarness({ record }: { record: Extract<UpstreamRecord, { kind: 'cluster' }> }) {
  const form = useForm<UpstreamEditorValues>({ defaultValues: valuesFromRecord(record) });
  return (
    <FormProvider {...form}>
      <UpstreamKindConfigSection record={record} onPatch={() => {}} />
    </FormProvider>
  );
}

describe('cluster routing settings', () => {
  it('shows the stored session stickiness mode', () => {
    renderInApp(<ConfigHarness record={makeClusterRecord()} />);
    const stickiness = screen.getByRole('combobox', { name: i18n.t('upstreams.editor.cluster.stickiness.label') });
    expect(stickiness.textContent).toBe(i18n.t('upstreams.editor.cluster.stickiness.session'));
  });

  it('shows the stored quota weighting switch', () => {
    renderInApp(<ConfigHarness record={makeClusterRecord({ config: { stickiness: { mode: 'session' }, quotaWeighting: true } })} />);
    const quotaWeighting = screen.getByRole('switch', { name: i18n.t('upstreams.editor.cluster.quotaWeighting.label') }) as HTMLInputElement;
    expect(quotaWeighting.checked).toBe(true);
  });
});
