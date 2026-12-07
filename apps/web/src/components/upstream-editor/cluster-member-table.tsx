import {
  AddRegular,
  ArrowDownloadRegular,
  CopyRegular,
  DismissRegular,
  EditRegular,
} from '@fluentui/react-icons';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';

import { isPersisted, manualModelsSupported } from './data';
import { api, callApi } from '../../api/client';
import type { ClusterMemberCooldown, ListedUpstreamRecord, UpstreamRecord } from '../../api/types';
import { fluentComponents } from '../../fluent';
import { useTranslation } from '../../i18n/translation';
import { dateTime, relativeTime } from '../../lib/format-time';
import { useLocale } from '../../lib/use-locale';
import { useMediaQuery } from '../../lib/use-media-query';
import { useNow } from '../../lib/use-now';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { DialogShell } from '../ui/dialog-shell';
import { Dropdown } from '../ui/fluent-form-controls';
import { useNarrowListItemClass } from '../ui/narrow-list-item';
import { PANEL_INSET_CLASS } from '../ui/panel';
import { moveItem, ReorderHandle, useReorderList } from '../ui/reorder-list';
import { RouteMenuItem } from '../ui/route-menu-item';
import { ScrollArea } from '../ui/scroll-area';
import { StatusBadge } from '../ui/status-badge';
import {
  TABLE_ACTIONS_WIDTH,
  TableActions,
  TableCentredCell,
  TableCentredHeader,
  TableTrailingHeader,
} from '../ui/table-actions';
import { TableColumns } from '../ui/table-columns';
import { TooltipIconButton } from '../ui/tooltip-icon-button';
import { UpstreamSignals } from '../upstreams/signals';
import { UpstreamBadge, UpstreamKindIcon } from '../upstreams/upstream-kind-badge';
import { ALL_UPSTREAM_KINDS } from '@floway-dev/upstream/browser';
import { computeTrafficShares } from '@floway-dev/upstream-cluster/browser';

const {
  Button,
  DialogActions,
  DialogTitle,
  Field,
  Input,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Option,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
} = fluentComponents;

const CLUSTER_TABLE_MIN_WIDTH = '940px';
// Where the member table gives way to a list, as the model table does.
const MEMBER_LIST_QUERY = '(max-width: 760px)';
const CREATE_MEMBER_KINDS = ALL_UPSTREAM_KINDS.filter(k => k !== 'cluster');

export function ClusterMembersWorkspace({
  availableUpstreams = [],
  memberCooldowns = [],
  members: initialMembers = [],
  record,
}: {
  availableUpstreams?: readonly ListedUpstreamRecord[] | undefined;
  memberCooldowns?: readonly ClusterMemberCooldown[] | undefined;
  members?: readonly ListedUpstreamRecord[] | undefined;
  record: Extract<UpstreamRecord, { kind: 'cluster' }>;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const now = useNow(1_000);
  const navigate = useNavigate();
  const narrow = useMediaQuery(MEMBER_LIST_QUERY);
  const narrowItem = useNarrowListItemClass();

  const [members, setMembers] = useState<ListedUpstreamRecord[]>([...initialMembers]);
  const [availableList, setAvailableList] = useState<ListedUpstreamRecord[]>([...availableUpstreams]);
  const [memberToRemove, setMemberToRemove] = useState<ListedUpstreamRecord | null>(null);
  const [moveInOpen, setMoveInOpen] = useState(false);
  const [selectedMoveInId, setSelectedMoveInId] = useState<string>('');
  const [moveInWeight, setMoveInWeight] = useState<number>(100);
  const [moveInError, setMoveInError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const persisted = isPersisted(record);
  const shares = computeTrafficShares(
    members.map(member => ({ enabled: member.enabled, weight: member.cluster_weight ?? 100 })),
  );
  const cooldowns = useMemo(
    () => new Map(memberCooldowns.map(state => [state.memberId, state])),
    [memberCooldowns],
  );

  const handleToggleEnabled = async (member: ListedUpstreamRecord, enabled: boolean) => {
    setMembers(prev => prev.map(m => (m.id === member.id ? { ...m, enabled } : m)));
    await callApi(() => api.api.upstreams[':id'].$patch({ param: { id: member.id }, json: { enabled } }));
  };

  const handleWeightChange = async (member: ListedUpstreamRecord, cluster_weight: number) => {
    setMembers(prev => prev.map(m => (m.id === member.id ? { ...m, cluster_weight } : m)));
    await callApi(() => api.api.upstreams[':id'].$patch({ param: { id: member.id }, json: { cluster_weight } }));
  };

  const handleRemoveMember = async () => {
    if (!memberToRemove) return;
    setSubmitting(true);
    const target = memberToRemove;
    const result = await callApi(() => api.api.upstreams[':id'].cluster.$delete({ param: { id: target.id } }));
    setSubmitting(false);
    if (!result.error) {
      setMembers(prev => prev.filter(m => m.id !== target.id));
      setAvailableList(prev => [...prev, { ...target, cluster_id: null, cluster_weight: null }]);
      setMemberToRemove(null);
    }
  };

  const handleMoveIn = async () => {
    if (!selectedMoveInId) return;
    setSubmitting(true);
    setMoveInError(null);
    const targetId = selectedMoveInId;
    const weight = moveInWeight;
    const result = await callApi(() => api.api.upstreams[':id'].cluster.$post({
      param: { id: targetId },
      json: { cluster_id: record.id, weight },
    }));
    setSubmitting(false);
    if (result.error) {
      setMoveInError(result.error.message);
      return;
    }
    const moved = availableList.find(u => u.id === targetId);
    if (moved) {
      const added: ListedUpstreamRecord = {
        ...moved,
        cluster_id: record.id,
        cluster_weight: weight,
      };
      setMembers(prev => [...prev, added]);
      setAvailableList(prev => prev.filter(u => u.id !== targetId));
    }
    setMoveInOpen(false);
    setSelectedMoveInId('');
    setMoveInWeight(100);
  };

  const reorder = useReorderList({
    disabled: !persisted || members.length <= 1,
    grabOnly: members.length === 1,
    length: members.length,
    onDrop: async (from, to) => {
      const reordered = moveItem(members, from, to);
      setMembers(reordered);
      await callApi(() => api.api.upstreams[':id'].members.order.$put({
        param: { id: record.id },
        json: { ids: reordered.map(m => m.id) },
      }));
    },
    onReorder: (from, to) => {
      setMembers(prev => moveItem(prev, from, to));
    },
  });

  // One member's controls, which the table lays out in columns and the narrow
  // list stacks under the member's name.
  const memberParts = (member: ListedUpstreamRecord, index: number) => {
    // Cooldown is per model: the member keeps serving the models that are not
    // cooling, so the line under the badge names the ones that are.
    const states = cooldowns.get(member.id)?.models ?? [];
    const failures = states.reduce((most, state) => Math.max(most, state.consecutiveFailures), 0);
    const coolingModels = states.filter(state => state.cooledUntil > now);
    const cooledUntil = coolingModels.length > 0 ? Math.max(...coolingModels.map(state => state.cooledUntil)) : null;
    const coolingLabel = cooledUntil === null ? null : t('upstreams.editor.cluster.cooldown.cooling', {
      time: relativeTime(cooledUntil, locale, { now }) ?? dateTime(cooledUntil, locale),
    });
    // The badge keeps to one short line in the narrow status column; which
    // models are cooling, and the failure streak, read underneath it.
    const detail = [
      coolingModels.map(state => state.modelId).join(', '),
      failures > 0 ? t('upstreams.editor.cluster.cooldown.failures', { count: failures }) : '',
    ].filter(part => part !== '').join(' · ');
    const modelCount =
      member.modelsCache?.modelCount
      ?? (manualModelsSupported(member) ? member.manual_models.length : 0);
    return {
      handle: <ReorderHandle
        {...reorder.handleProps(persisted ? index : -1)}
        label={t('upstreams.editor.cluster.reorderMemberNamed', {
          name: member.name,
        })}
      />,
      // The member reads as it does on the upstream list: its badge names it
      // and links to its editor, and the account line below carries the kind's
      // plan and quota signals.
      name: <div className="grid min-w-0 gap-0.5 justify-items-start">
        <UpstreamBadge label={member.name} to={`/dashboard/providers/upstreams/${encodeURIComponent(member.id)}?from=cluster`} upstream={member} />
        <UpstreamSignals record={member} />
      </div>,
      status: <span className="grid gap-0.5 justify-items-start min-w-0">
        <StatusBadge tone={coolingLabel === null ? 'success' : 'warning'}>
          {coolingLabel ?? t('upstreams.editor.cluster.cooldown.available')}
        </StatusBadge>
        {detail !== '' && <Text block className="text-fui-fg2 max-w-full" size={200} title={detail} truncate wrap={false}>{detail}</Text>}
      </span>,
      enabled: <Switch
        aria-label={t('upstreams.editor.cluster.memberEnabledAria', {
          name: member.name,
        })}
        checked={member.enabled}
        onChange={(_, data) => void handleToggleEnabled(member, data.checked)}
      />,
      weight: <Input
        aria-label={t('upstreams.editor.cluster.memberWeightAria', {
          name: member.name,
        })}
        className="w-20 font-mono"
        min={0}
        onChange={(_, data) => {
          const weight = Number.parseInt(data.value, 10);
          void handleWeightChange(
            member,
            Number.isFinite(weight) && weight >= 0 ? weight : 0,
          );
        }}
        step={1}
        type="number"
        value={String(member.cluster_weight ?? 100)}
      />,
      share: `${((shares[index] ?? 0) * 100).toFixed(1)}%`,
      models: modelCount,
      actions: <TableActions>
        <TooltipIconButton
          icon={<EditRegular />}
          label={t('upstreams.editor.cluster.editMemberNamed', {
            name: member.name,
          })}
          onClick={() =>
            void navigate(
              `/dashboard/providers/upstreams/${encodeURIComponent(member.id)}?from=cluster`,
            )}
        />
        <TooltipIconButton
          icon={<CopyRegular />}
          label={t('upstreams.editor.cluster.copyMemberNamed', {
            name: member.name,
          })}
          onClick={() =>
            void navigate(
              `/dashboard/providers/upstreams/${encodeURIComponent(member.id)}/copy`,
            )}
        />
        <TooltipIconButton
          danger
          icon={<DismissRegular />}
          label={t('upstreams.editor.cluster.removeMemberNamed', {
            name: member.name,
          })}
          onClick={() => setMemberToRemove(member)}
        />
      </TableActions>,
    };
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={`flex items-center justify-between gap-4 ${PANEL_INSET_CLASS}`}>
        <div className="grid min-w-0 gap-0.5">
          <Text size={400} weight="semibold">
            {t('upstreams.editor.cluster.members')}
          </Text>
          <Text className="text-fui-fg2" size={200}>
            {persisted
              ? t('upstreams.editor.cluster.membersHint')
              : t('upstreams.editor.cluster.saveBeforeMembers')}
          </Text>
          {persisted && (
            <Text className="text-fui-fg2" size={200}>
              {t('upstreams.editor.cluster.cooldownScopeHint')}
            </Text>
          )}
        </div>
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <Button
              appearance="primary"
              className="flex-none"
              disabled={!persisted}
              icon={<AddRegular />}
            >
              {t('upstreams.editor.cluster.addMember')}
            </Button>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <Menu>
                <MenuTrigger disableButtonEnhancement>
                  <MenuItem icon={<AddRegular />}>
                    {t('upstreams.editor.cluster.addMemberNew')}
                  </MenuItem>
                </MenuTrigger>
                <MenuPopover>
                  <MenuList>
                    {CREATE_MEMBER_KINDS.map(kind => (
                      <RouteMenuItem
                        icon={{
                          children: <UpstreamKindIcon kind={kind} className="h-5 w-5" />,
                          className: 'self-center',
                        }}
                        key={kind}
                        to={`/dashboard/providers/upstreams/new/${kind}?cluster_id=${encodeURIComponent(record.id)}`}
                      >
                        {t(`upstreams.kinds.${kind}.label`)}
                      </RouteMenuItem>
                    ))}
                  </MenuList>
                </MenuPopover>
              </Menu>
              <MenuItem
                icon={<ArrowDownloadRegular />}
                onClick={() => {
                  setSelectedMoveInId(availableList[0]?.id ?? '');
                  setMoveInOpen(true);
                }}
              >
                {t('upstreams.editor.cluster.addMemberMoveIn')}
              </MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
      </div>

      {narrow
        // The same members in the same order, reordered by the same grip; with
        // no column heads, the share and model count name themselves.
        ? <div {...reorder.listProps()} aria-label={t('upstreams.editor.cluster.members')} role="list">
            {members.map((member, index) => {
              const parts = memberParts(member, index);
              return <div {...reorder.itemProps(index, `${narrowItem.item} px-[var(--floway-panel-inset)]`)} key={member.id} role="listitem">
                <div className="flex items-start gap-2 min-w-0">
                  {parts.handle}
                  <div className="grid gap-2 min-w-0 flex-1">
                    {parts.name}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      {parts.status}
                      <Text className="text-fui-fg2" size={200}>
                        {t('upstreams.editor.cluster.memberColumns.share')} <span className="font-mono">{parts.share}</span>
                        {' · '}
                        {t('upstreams.editor.cluster.memberColumns.models')} <span className="font-mono">{parts.models}</span>
                      </Text>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      {parts.enabled}
                      <span className="inline-flex items-center gap-2">
                        <Text size={200}>{t('upstreams.editor.cluster.memberColumns.weight')}</Text>
                        {parts.weight}
                      </span>
                      <span className="ml-auto">{parts.actions}</span>
                    </div>
                  </div>
                </div>
              </div>;
            })}
          </div>
        : <ScrollArea axes="both" className="min-h-0 flex-1">
            <Table
              aria-label={t('upstreams.editor.cluster.members')}
              style={{ minWidth: CLUSTER_TABLE_MIN_WIDTH }}
            >
              <TableColumns
                widths={['50px', null, '200px', '80px', '100px', '100px', '80px', TABLE_ACTIONS_WIDTH]}
              />
              <TableHeader>
                <TableRow>
                  <TableHeaderCell />
                  <TableHeaderCell>
                    {t('upstreams.editor.cluster.memberColumns.name')}
                  </TableHeaderCell>
                  <TableCentredHeader>
                    {t('upstreams.editor.cluster.memberColumns.status')}
                  </TableCentredHeader>
                  <TableCentredHeader>
                    {t('upstreams.editor.cluster.memberColumns.enabled')}
                  </TableCentredHeader>
                  <TableCentredHeader>
                    {t('upstreams.editor.cluster.memberColumns.weight')}
                  </TableCentredHeader>
                  <TableCentredHeader>
                    {t('upstreams.editor.cluster.memberColumns.share')}
                  </TableCentredHeader>
                  <TableCentredHeader>
                    {t('upstreams.editor.cluster.memberColumns.models')}
                  </TableCentredHeader>
                  <TableTrailingHeader>
                    {t('upstreams.editor.cluster.memberColumns.actions')}
                  </TableTrailingHeader>
                </TableRow>
              </TableHeader>
              <TableBody {...reorder.listProps()}>
                {members.map((member, index) => {
                  const parts = memberParts(member, index);
                  return (
                    <TableRow key={member.id} {...reorder.itemProps(index)}>
                      <TableCell>{parts.handle}</TableCell>
                      <TableCell className="overflow-hidden">{parts.name}</TableCell>
                      <TableCentredCell>{parts.status}</TableCentredCell>
                      <TableCentredCell>{parts.enabled}</TableCentredCell>
                      <TableCentredCell>{parts.weight}</TableCentredCell>
                      <TableCentredCell>
                        <span className="font-mono">{parts.share}</span>
                      </TableCentredCell>
                      <TableCentredCell>
                        <span className="font-mono">{parts.models}</span>
                      </TableCentredCell>
                      <TableCell>{parts.actions}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </ScrollArea>}

      {memberToRemove && (
        <ConfirmDialog
          actionLabel={t('upstreams.editor.cluster.removeMember.confirm')}
          busy={submitting}
          message={t('upstreams.editor.cluster.removeMember.message', {
            name: memberToRemove.name,
          })}
          onConfirm={() => void handleRemoveMember()}
          onOpenChange={open => {
            if (!open) setMemberToRemove(null);
          }}
          open={Boolean(memberToRemove)}
          title={t('upstreams.editor.cluster.removeMember.title')}
        />
      )}

      {moveInOpen && (
        <DialogShell
          actions={
            <DialogActions>
              <Button disabled={submitting} onClick={() => setMoveInOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                appearance="primary"
                disabled={!selectedMoveInId || submitting}
                onClick={() => void handleMoveIn()}
              >
                {t('upstreams.editor.cluster.moveIn.confirm')}
              </Button>
            </DialogActions>
          }
          onOpenChange={(_, data) => {
            if (!submitting) setMoveInOpen(data.open);
          }}
          open={moveInOpen}
          title={<DialogTitle>{t('upstreams.editor.cluster.moveIn.title')}</DialogTitle>}
        >
          <div className="grid gap-4 py-2">
            {moveInError && (
              <Text className="text-[var(--colorStatusDangerForeground1)]" size={200}>
                {moveInError}
              </Text>
            )}
            {availableList.length === 0 ? (
              <Text className="text-fui-fg2">
                {t('upstreams.editor.cluster.moveIn.noUpstreams')}
              </Text>
            ) : (
              <>
                <Field label={t('upstreams.editor.cluster.moveIn.selectUpstream')}>
                  <Dropdown
                    placeholder={t('upstreams.editor.cluster.moveIn.upstreamPlaceholder')}
                    value={
                      availableList.find(u => u.id === selectedMoveInId)?.name
                      ?? selectedMoveInId
                    }
                    onOptionSelect={(_, data) => {
                      if (data.optionValue) setSelectedMoveInId(data.optionValue);
                    }}
                  >
                    {availableList.map(u => (
                      <Option key={u.id} value={u.id} text={u.name}>
                        {u.name}
                      </Option>
                    ))}
                  </Dropdown>
                </Field>
                <Field label={t('upstreams.editor.cluster.moveIn.weight')}>
                  <Input
                    min={0}
                    step={1}
                    type="number"
                    value={String(moveInWeight)}
                    onChange={(_, data) => {
                      const val = Number.parseInt(data.value, 10);
                      setMoveInWeight(Number.isFinite(val) && val >= 0 ? val : 0);
                    }}
                  />
                </Field>
              </>
            )}
          </div>
        </DialogShell>
      )}
    </div>
  );
}
