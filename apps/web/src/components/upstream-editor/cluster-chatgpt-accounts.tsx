import { useEffect, useState } from 'react';
import { FormProvider, useForm } from 'react-hook-form';
import { useRevalidator } from 'react-router';

import { ChatGPTAccountCard } from './chatgpt-account-card';
import { ChatGPTImportForm } from './chatgpt-import';
import { valuesFromRecord, type UpstreamEditorValues } from './data';
import { api, callApi } from '../../api/client';
import type { ListedUpstreamRecord, UpstreamRecord } from '../../api/types';
import { fluentComponents } from '../../fluent';
import { useTranslation } from '../../i18n/translation';
import { formatUsd } from '../../lib/decimal-display';
import { pickDistinctHue } from '../../lib/hue';
import { useLocale } from '../../lib/use-locale';
import { DialogShell } from '../ui/dialog-shell';
import { OutcomeMessageBar } from '../ui/outcome-message-bar';
import type { ChatGPTRecord } from '../upstreams/chatgpt-account';
import { UpstreamBadge } from '../upstreams/upstream-kind-badge';
import { createUsageOverviewLoader } from '../usage/data';
import { formatCompactDecimalCount } from '../usage/format';
import { summarizeUsage } from '../usage/plot';
import type { TokenSummary } from '../usage/types';
import { usageUpstreamDimensionValue } from '@floway-dev/protocols/browser';

const { Button, DialogActions, DialogTitle, Text } = fluentComponents;

// The window each account's usage line covers.
const USAGE_RANGE = '7d' as const;

type Blueprint = Extract<UpstreamRecord, { kind: 'chatgpt' }>;

// Null while loading, 'unavailable' once the read failed: a failed read is not
// an account with no usage.
const useAccountUsage = (memberIds: readonly string[]): Map<string, TokenSummary> | 'unavailable' | null => {
  const [usage, setUsage] = useState<Map<string, TokenSummary> | 'unavailable' | null>(null);
  const key = memberIds.join('\u0000');
  useEffect(() => {
    const ids = key === '' ? [] : key.split('\u0000');
    const controller = new AbortController();
    void createUsageOverviewLoader()(USAGE_RANGE, 'upstream', {
      model: [], upstream: ids.map(usageUpstreamDimensionValue), userId: [], keyId: [],
    }, Date.now(), controller.signal).then(result => {
      if (controller.signal.aborted) return;
      if (result.error) {
        setUsage('unavailable');
        return;
      }
      const grouped = Map.groupBy(result.data.series, record => record.group);
      setUsage(new Map(ids.map(id => [id, summarizeUsage(grouped.get(usageUpstreamDimensionValue(id)) ?? [])])));
    });
    return () => controller.abort();
  }, [key]);
  return usage;
};

function ImportAccountDialog({ blueprint, cluster, hue, onClose }: { blueprint: Blueprint; cluster: string; hue: number; onClose: () => void }) {
  const { t } = useTranslation();
  const revalidator = useRevalidator();
  const record = { ...blueprint, hue } as ChatGPTRecord;
  const form = useForm<UpstreamEditorValues>({ defaultValues: valuesFromRecord(record) });
  const [error, setError] = useState<string | null>(null);
  const imported = async (patch: { config?: unknown; state?: unknown }) => {
    const email = (patch.config as { accounts?: Array<{ email?: string | null }> } | undefined)?.accounts?.[0]?.email ?? null;
    const created = await callApi(() => api.api.upstreams.$post({
      json: {
        kind: 'chatgpt', name: email === null ? 'ChatGPT' : `ChatGPT · ${email}`, enabled: true, usage_refresh_interval_minutes: 0, hue,
        config: patch.config, state: patch.state, cluster_id: cluster, cluster_weight: 100,
      } as never,
    }));
    if (created.error) {
      setError(created.error.message);
      return;
    }
    onClose();
    await revalidator.revalidate();
  };
  return <DialogShell
    actions={<DialogActions><Button onClick={onClose}>{t('common.dismiss')}</Button></DialogActions>}
    onOpenChange={(_, data) => { if (!data.open) onClose(); }}
    open
    title={<DialogTitle>{t('upstreams.editor.cluster.chatgpt.import')}</DialogTitle>}
    width="editor"
  >
    {error && <OutcomeMessageBar onDismiss={() => setError(null)}>{error}</OutcomeMessageBar>}
    <FormProvider {...form}>
      <ChatGPTImportForm hasAccount={false} onImported={patch => void imported(patch)} record={record} />
    </FormProvider>
  </DialogShell>;
}

// A cluster whose members are all ChatGPT accounts manages them here: each
// account's card, its usage over the last seven days, and an import that adds
// the next account to the cluster without leaving the page.
export function ClusterChatGPTAccounts({ cluster, members, readOnly }: {
  cluster: Extract<UpstreamRecord, { kind: 'cluster' }>;
  members: readonly ListedUpstreamRecord[];
  readOnly: boolean;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const usage = useAccountUsage(members.map(member => member.id));
  const [blueprint, setBlueprint] = useState<Blueprint | null>(null);
  const [hue, setHue] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const openImport = async () => {
    const result = await callApi(() => api.api.upstreams.blueprint.$get({ query: { kind: 'chatgpt' } }));
    if (result.error) {
      setError(result.error.message);
      return;
    }
    if (result.data.kind !== 'chatgpt') throw new TypeError(`The upstream blueprint answered for ${result.data.kind}, not chatgpt`);
    setHue(pickDistinctHue(members.map(member => member.hue)));
    setBlueprint(result.data as unknown as Blueprint);
  };
  return <div className="grid gap-4 min-w-0">
    {error && <OutcomeMessageBar onDismiss={() => setError(null)}>{error}</OutcomeMessageBar>}
    {members.map(member => {
      const summary = usage === 'unavailable' || usage === null ? undefined : usage.get(member.id);
      return <div className="grid gap-2 min-w-0" key={member.id}>
        <UpstreamBadge label={member.name} to={`/dashboard/providers/upstreams/${encodeURIComponent(member.id)}?from=cluster`} upstream={member} />
        <ChatGPTAccountCard readOnly record={member as unknown as ChatGPTRecord} />
        <Text size={200} className="text-fui-fg2 tabular-nums">{usage === 'unavailable'
          ? t('upstreams.editor.cluster.chatgpt.usageUnavailable')
          : summary === undefined
            ? t('upstreams.editor.cluster.chatgpt.usageLoading')
            : t('upstreams.editor.cluster.chatgpt.usage', {
                requests: summary.requests,
                tokens: formatCompactDecimalCount(summary.total, locale),
                cost: formatUsd(summary.cost),
              })}</Text>
      </div>;
    })}
    {!readOnly && <Button className="justify-self-start" onClick={() => void openImport()}>{t('upstreams.editor.cluster.chatgpt.import')}</Button>}
    {blueprint !== null && <ImportAccountDialog blueprint={blueprint} cluster={cluster.id} hue={hue} onClose={() => setBlueprint(null)} />}
  </div>;
}
