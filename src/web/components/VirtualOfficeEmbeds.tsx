import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Conversation, ConversationGroup, ConversationSummary, ProviderStatus, VirtualOfficeSnapshot } from '../../shared/types';
import {
  buildLiveConversationRoom,
  buildUnifiedOffice,
  officeConvSignature,
  partitionOfficeFloors,
  sliceOfficeWorld,
} from '../../shared/virtualOffice';
import { api } from '../api';
import { navigate } from '../App';
import { useT } from '../i18n';
import { hashFor } from '../route';
import { ArrowUpRightIcon, OfficeIcon } from './icons';
import { Loading } from './Loading';
import { VirtualOfficeBuildingOverview, VirtualOfficeFloorBar } from './VirtualOfficeBuilding';
import { VirtualOfficeStage } from './VirtualOfficeStage';
import '../virtualOffice.css';

/**
 * Embedded Project Virtual Office shown inside `TaskBoard` when the user switches the project view to "Office".
 * Strictly renders the exact `{ kind: 'project', groupId }` subset of the unified HQ world.
 */
export function ProjectVirtualOffice({
  groupId,
  conversations,
  providers,
  viewSwitch,
}: {
  groupId: string;
  conversations: ConversationSummary[];
  providers?: ProviderStatus[];
  viewSwitch?: ReactNode;
}) {
  const t = useT();
  const o = t.office;
  const [snapshot, setSnapshot] = useState<VirtualOfficeSnapshot | undefined>();
  const [error, setError] = useState('');
  const [activeFloor, setActiveFloor] = useState<number | null>(null);

  const mountedRef = useRef(true);
  const reqSeqRef = useRef(0);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    try {
      const next = await api.virtualOffice();
      if (!mountedRef.current || seq !== reqSeqRef.current) return;
      setSnapshot(next);
      setError('');
    } catch (e) {
      if (!mountedRef.current || seq !== reqSeqRef.current) return;
      setError((e as Error).message);
    }
  }, []);

  const sig = useMemo(() => officeConvSignature(conversations.filter((c) => c.groupId === groupId)), [conversations, groupId]);

  useEffect(() => {
    void load();
  }, [load, sig]);

  const anyRunning = useMemo(() => conversations.some((c) => c.groupId === groupId && c.running), [conversations, groupId]);

  useEffect(() => {
    if (!anyRunning) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [anyRunning, load]);

  useEffect(() => {
    setActiveFloor(null);
  }, [groupId]);

  const sliced = useMemo(() => {
    if (!snapshot) return undefined;
    return sliceOfficeWorld(buildUnifiedOffice(snapshot), { kind: 'project', groupId });
  }, [snapshot, groupId]);

  const buildingPlan = useMemo(() => (sliced ? partitionOfficeFloors(sliced) : undefined), [sliced]);
  const isMultiFloor = Boolean(buildingPlan?.multiFloor);
  useEffect(() => {
    if (!isMultiFloor) setActiveFloor(null);
  }, [isMultiFloor]);
  const effectiveFloor =
    buildingPlan?.multiFloor && activeFloor !== null ? Math.min(Math.max(1, activeFloor), buildingPlan.floors.length) : null;
  const stageSliced =
    buildingPlan && !buildingPlan.multiFloor
      ? buildingPlan.floors[0]?.sliced
      : effectiveFloor !== null
        ? buildingPlan?.floors[effectiveFloor - 1]?.sliced
        : undefined;

  return (
    <div className="vo-project-embed">
      <div className="vo-project-embed-bar">
        {viewSwitch}
        <div className="vo-inline-actions">
          <a className="ghost small-button" href={hashFor({ page: 'office', scope: { kind: 'all' } })}>
            <OfficeIcon size={14} />
            <span>{o.jumpAll}</span>
          </a>
          <a className="ghost small-button" href={hashFor({ page: 'office', scope: { kind: 'project', groupId } })}>
            <span>{o.openFull}</span>
            <ArrowUpRightIcon size={14} />
          </a>
        </div>
      </div>

      {!snapshot && !error ? (
        <div className="vo-stage-shell is-embedded">
          <div className="vo-empty">
            <Loading page />
          </div>
        </div>
      ) : error ? (
        <div className="vo-stage-shell is-embedded">
          <div className="vo-empty">
            <p className="danger-text">{error}</p>
            <button type="button" className="ghost small-button" onClick={() => void load()}>
              {o.refresh}
            </button>
          </div>
        </div>
      ) : (
        buildingPlan &&
        (buildingPlan.multiFloor && effectiveFloor === null ? (
          <VirtualOfficeBuildingOverview plan={buildingPlan} onSelectFloor={setActiveFloor} variant="embedded" />
        ) : (
          <>
            {buildingPlan.multiFloor && effectiveFloor !== null && (
              <VirtualOfficeFloorBar
                plan={buildingPlan}
                activeFloor={effectiveFloor}
                onSelectFloor={setActiveFloor}
                onBackToOverview={() => setActiveFloor(null)}
              />
            )}
            {stageSliced && (
              <VirtualOfficeStage
                sliced={stageSliced}
                providers={providers}
                floorKey={effectiveFloor ?? undefined}
                onSelectRoom={(room) => navigate({ page: 'chat', id: room.id })}
                onOpenRoom={(room) => navigate({ page: 'chat', id: room.id })}
                variant="embedded"
                emptyMessage={o.emptyZone}
              />
            )}
          </>
        ))
      )}
    </div>
  );
}

/**
 * Live inline Conversation Virtual Office shown inside `ChatView` when toggled on.
 * Fuses live SSE conversation state directly into the `{ kind: 'conversation', convId }` subset
 * of the unified 2.5D studio, with one-click drill-up to its parent Project/Group or Unified HQ.
 */
export function ConversationVirtualOffice({
  conv,
  group,
  activeAgentIds,
  waitingApproval,
  providers,
  onClose,
}: {
  conv: Conversation;
  group?: ConversationGroup;
  activeAgentIds: readonly string[];
  waitingApproval: boolean;
  providers?: ProviderStatus[];
  onClose: () => void;
}) {
  const t = useT();
  const o = t.office;

  const sliced = useMemo(() => {
    const room = buildLiveConversationRoom({
      conv,
      groupId: group?.id,
      activeAgentIds,
      waitingApproval,
    });
    const snapshot: VirtualOfficeSnapshot = {
      generatedAt: conv.updatedAt,
      groups: group ? [group] : [],
      rooms: [room],
    };
    return sliceOfficeWorld(buildUnifiedOffice(snapshot), { kind: 'conversation', convId: conv.id });
  }, [conv, group, activeAgentIds, waitingApproval]);

  const parentHref = group
    ? hashFor({
        page: 'office',
        scope: group.task ? { kind: 'project', groupId: group.id } : { kind: 'group', groupId: group.id },
      })
    : undefined;

  return (
    <section className="vo-inline-panel" aria-label={o.inlineTitle}>
      <div className="vo-inline-bar">
        <span className="vo-inline-title">
          <OfficeIcon size={15} />
          <span>{o.inlineTitle}</span>
        </span>
        <div className="vo-inline-actions">
          {group && parentHref && (
            <a className="ghost small-button" href={parentHref}>
              <span>{o.jumpParent(group.name)}</span>
            </a>
          )}
          <a className="ghost small-button" href={hashFor({ page: 'office', scope: { kind: 'all' } })}>
            <span>{o.jumpAll}</span>
          </a>
          <a className="ghost small-button" href={hashFor({ page: 'office', scope: { kind: 'conversation', convId: conv.id } })}>
            <span>{o.expandFull}</span>
            <ArrowUpRightIcon size={14} />
          </a>
          <button type="button" className="ghost small-button" onClick={onClose}>
            {o.hideInline}
          </button>
        </div>
      </div>

      <VirtualOfficeStage sliced={sliced} providers={providers} variant="compact" />
    </section>
  );
}
