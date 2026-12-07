import { fluentComponents } from '../../fluent';
import { useTranslation, type TFunction } from '../../i18n/translation';
import { formatDuration } from '../../lib/format-duration';
import { upstreamLabel } from '../../lib/upstream-label';
import { useLocale } from '../../lib/use-locale';
import { StatusBadge } from '../ui/status-badge';
import type { DumpRecord } from '@floway-dev/gateway/browser';

const { Table, TableBody, TableCell, TableHeader, TableHeaderCell, TableRow, Text } = fluentComponents;

type Routing = NonNullable<NonNullable<DumpRecord['capture']>['routing']>;
type Attempt = Routing['attempts'][number];

const outcomeBadge = (attempt: Attempt | undefined, t: TFunction) => {
  if (attempt === undefined) return <Text size={200} className="text-fui-fg3">{t('requests.routing.notTried')}</Text>;
  if (attempt.outcome === 'ok') return <StatusBadge tone="success">{attempt.status ?? t('requests.routing.outcomes.ok')}</StatusBadge>;
  if (attempt.outcome === 'transport') return <StatusBadge tone="danger">{t('requests.routing.outcomes.transport')}</StatusBadge>;
  if (attempt.outcome === 'error') return <StatusBadge tone="danger">{t('requests.routing.outcomes.error')}</StatusBadge>;
  return <StatusBadge tone={attempt.status !== undefined && attempt.status >= 500 ? 'danger' : 'warning'}>{attempt.status ?? '—'}</StatusBadge>;
};

// The order the failover loop tried candidates in and what each attempt came
// to. Candidates and attempts line up one to one: the loop tries them in order
// and stops at the first success.
export function RoutingTrace({ routing }: { routing: Routing | undefined }) {
  const { t } = useTranslation();
  const locale = useLocale();
  if (routing === undefined) return null;
  return <div className="grid gap-2">
    <Text weight="semibold">{t('requests.routing.title')}</Text>
    <Table size="extra-small" aria-label={t('requests.routing.title')} style={{ tableLayout: 'auto' }}>
      <TableHeader>
        <TableRow>
          <TableHeaderCell>{t('requests.routing.columns.order')}</TableHeaderCell>
          <TableHeaderCell>{t('requests.routing.columns.upstream')}</TableHeaderCell>
          <TableHeaderCell>{t('requests.routing.columns.model')}</TableHeaderCell>
          <TableHeaderCell>{t('requests.routing.columns.outcome')}</TableHeaderCell>
          <TableHeaderCell>{t('requests.routing.columns.duration')}</TableHeaderCell>
        </TableRow>
      </TableHeader>
      <TableBody>
        {routing.candidates.map((candidate, index) => {
          const attempt = routing.attempts[index];
          return <TableRow key={index}>
            <TableCell className="tabular-nums">{index + 1}</TableCell>
            <TableCell>{upstreamLabel({ name: candidate.upstreamName, cluster: candidate.cluster ?? null })}</TableCell>
            <TableCell className="font-mono">{candidate.modelId}</TableCell>
            <TableCell>
              <span className="inline-flex items-center gap-1.5">
                {outcomeBadge(attempt, t)}
                {attempt?.local === true && <Text size={200} className="text-fui-fg3">{t('requests.routing.local')}</Text>}
              </span>
            </TableCell>
            <TableCell className="tabular-nums">{attempt === undefined ? '—' : formatDuration(attempt.durationMs, locale)}</TableCell>
          </TableRow>;
        })}
      </TableBody>
    </Table>
  </div>;
}
