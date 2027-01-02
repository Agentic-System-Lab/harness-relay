import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type {
  ConversationGroup,
  ConversationSummary,
  ProviderStatus,
  VirtualOfficeFilter,
  VirtualOfficeMacroKind,
  VirtualOfficeRoom,
  VirtualOfficeScope,
  VirtualOfficeSnapshot,
} from '../../shared/types';
import {
  buildUnifiedOffice,
  officeConvSignature,
  partitionOfficeFloors,
  sliceOfficeWorld,
  type OfficeZone,
} from '../../shared/virtualOffice';
import { api } from '../api';
import { navigate } from '../App';
import { useT } from '../i18n';
import { hashFor } from '../route';
import { ArrowUpRightIcon, ChevronIcon, OfficeIcon } from './icons';
import { Loading } from './Loading';
import { MemberIdentity } from './MemberAvatar';
import { VirtualOfficeBuildingOverview, VirtualOfficeFloorBar } from './VirtualOfficeBuilding';
import { VirtualOfficeStage } from './VirtualOfficeStage';
import '../virtualOffice.css';

interface VirtualOfficePageProps {
  scope: VirtualOfficeScope;
  conversations: ConversationSummary[];
  groups: ConversationGroup[];
  providers: ProviderStatus[];
}

/**
 * Full-page 2.5D Isometric Virtual Office (`#/office`, `#/office/project/:id`, `#/office/group/:id`, `#/office/chat/:id`).
 * Every Project Office, Group Office, and Conversation Office is rendered as an exact subset of the unified HQ world.
 */
export function VirtualOfficePage({ scope, conversations, groups, providers }: VirtualOfficePageProps) {
  const t = useT();
  const o = t.office;
  const [snapshot, setSnapshot] = useState<VirtualOfficeSnapshot | undefined>();
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<VirtualOfficeFilter>('all');
  const [activeFloor, setActiveFloor] = useState<number | null>(null);
  const [selectedRoomId, setSelectedRoomId] = useState<string | undefined>(scope.kind === 'conversation' ? scope.convId : undefined);
  const [inspectorHeight, setInspectorHeight] = useState<number | null>(null);
  const [resizingInspector, setResizingInspector] = useState(false);

  const mountedRef = useRef(true);
  const reqSeqRef = useRef(0);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const inspectorRef = useRef<HTMLElement | null>(null);
  const resizeDragRef = useRef<{ pointerId: number; startY: number; startH: number } | null>(null);

  const clampInspectorHeight = useCallback((rawH: number): number => {
    const bodyH = bodyRef.current?.getBoundingClientRect().height ?? 0;
    const minH = 136;
    const maxH = bodyH > 0 ? Math.max(minH, Math.floor(bodyH - 110)) : Math.max(minH, Math.round(rawH));
    return Math.round(Math.min(maxH, Math.max(minH, rawH)));
  }, []);

  const onInspectorResizeDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const curH = inspectorRef.current?.getBoundingClientRect().height;
    if (!curH) return;
    e.preventDefault();
    resizeDragRef.current = { pointerId: e.pointerId, startY: e.clientY, startH: curH };
    setResizingInspector(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  const onInspectorResizeMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = resizeDragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    setInspectorHeight(clampInspectorHeight(d.startH + (d.startY - e.clientY)));
  };

  const onInspectorResizeEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = resizeDragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    resizeDragRef.current = null;
    setResizingInspector(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  const onInspectorResizeKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const curH = inspectorHeight ?? inspectorRef.current?.getBoundingClientRect().height ?? 220;
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setInspectorHeight(clampInspectorHeight(curH + 28));
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setInspectorHeight(clampInspectorHeight(curH - 28));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setInspectorHeight(clampInspectorHeight(0));
    } else if (e.key === 'End') {
      e.preventDefault();
      setInspectorHeight(clampInspectorHeight(9999));
    }
  };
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

  // Load initially and refresh whenever sidebar conversations/groups change.
  const convSignature = useMemo(() => officeConvSignature(conversations), [conversations]);
  const groupSignature = useMemo(() => groups.map((g) => `${g.id}:${g.name}:${Boolean(g.task)}`).join('|'), [groups]);

  useEffect(() => {
    void load();
  }, [load, convSignature, groupSignature]);

  // Keep live working states fresh while visible and any conversation is running.
  const anyRunning = Boolean(snapshot?.rooms.some((r) => r.running) || conversations.some((c) => c.running));
  useEffect(() => {
    if (!anyRunning) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [anyRunning, load]);

  // Keep selection and floor overview aligned when switching scope or filter.
  useEffect(() => {
    if (scope.kind === 'conversation') {
      setSelectedRoomId(scope.convId);
      setFilter('all');
    } else {
      setSelectedRoomId(undefined);
    }
    setActiveFloor(null);
  }, [scope]);

  useEffect(() => {
    setActiveFloor(null);
    if (scope.kind !== 'conversation') setSelectedRoomId(undefined);
  }, [filter, scope.kind]);

  const world = useMemo(() => (snapshot ? buildUnifiedOffice(snapshot) : undefined), [snapshot]);
  const sliced = useMemo(() => (world ? sliceOfficeWorld(world, scope, filter) : undefined), [world, scope, filter]);
  const buildingPlan = useMemo(() => (sliced ? partitionOfficeFloors(sliced) : undefined), [sliced]);

  // Clear activeFloor when live room count drops back to single-floor so re-entering multi-floor later opens the overview cleanly.
  const isMultiFloor = Boolean(buildingPlan?.multiFloor);
  useEffect(() => {
    if (!isMultiFloor) setActiveFloor(null);
  }, [isMultiFloor]);

  // Clamp activeFloor if the number of floors shrinks after a live refresh.
  const effectiveFloorNumber =
    buildingPlan?.multiFloor && activeFloor !== null ? Math.min(Math.max(1, activeFloor), buildingPlan.floors.length) : null;
  const currentFloor =
    buildingPlan && !buildingPlan.multiFloor
      ? buildingPlan.floors[0]
      : effectiveFloorNumber !== null
        ? buildingPlan?.floors[effectiveFloorNumber - 1]
        : undefined;
  const stageSliced = currentFloor?.sliced ?? sliced;

  const selectedRoom: VirtualOfficeRoom | undefined = useMemo(() => {
    if (!world || !selectedRoomId) return undefined;
    return world.roomsById.get(selectedRoomId);
  }, [world, selectedRoomId]);

  const selectedZone: OfficeZone | undefined = useMemo(() => {
    if (!world || !selectedRoom) return undefined;
    return world.zoneByRoomId.get(selectedRoom.id);
  }, [world, selectedRoom]);

  const macroName = useCallback(
    (macro: VirtualOfficeMacroKind) => (macro === 'projects' ? o.macroProjects : macro === 'groups' ? o.macroGroups : o.macroStandalone),
    [o],
  );

  const scopeName = useMemo(() => {
    if (scope.kind === 'macro') return macroName(scope.macro);
    if (!world) return o.allSpace;
    if (scope.kind === 'all') return o.allSpace;
    if (scope.kind === 'project' || scope.kind === 'group') {
      return world.zones.find((z) => z.id === scope.groupId)?.name ?? o.title;
    }
    return world.roomsById.get(scope.convId)?.title ?? o.title;
  }, [world, scope, o, macroName]);

  const scopeSelectValue =
    scope.kind === 'all'
      ? 'all'
      : scope.kind === 'macro'
        ? `macro:${scope.macro}`
        : scope.kind === 'project'
          ? `project:${scope.groupId}`
          : scope.kind === 'group'
            ? `group:${scope.groupId}`
            : `conv:${scope.convId}`;

  const onScopeSelect = (val: string) => {
    if (val === 'all') {
      navigate({ page: 'office', scope: { kind: 'all' } });
      return;
    }
    const idx = val.indexOf(':');
    const kind = val.slice(0, idx);
    const id = val.slice(idx + 1);
    if (kind === 'macro' && (id === 'projects' || id === 'groups' || id === 'standalone')) {
      navigate({ page: 'office', scope: { kind: 'macro', macro: id } });
    } else if (kind === 'project') navigate({ page: 'office', scope: { kind: 'project', groupId: id } });
    else if (kind === 'group') navigate({ page: 'office', scope: { kind: 'group', groupId: id } });
  };

  const onEnterMacro = (macro: VirtualOfficeMacroKind) => {
    navigate({ page: 'office', scope: { kind: 'macro', macro } });
  };

  const onEnterZone = (zone: OfficeZone) => {
    if (zone.kind === 'project') navigate({ page: 'office', scope: { kind: 'project', groupId: zone.id } });
    else if (zone.kind === 'group') navigate({ page: 'office', scope: { kind: 'group', groupId: zone.id } });
    else navigate({ page: 'office', scope: { kind: 'macro', macro: 'standalone' } });
  };

  const projectZones = world?.zones.filter((z) => z.kind === 'project') ?? [];
  const groupZones = world?.zones.filter((z) => z.kind === 'group') ?? [];

  // Check existence against pre-filter `world` so filtering a valid Project/Group with 0 matching rooms
  // shows the filtered-empty message rather than "Space not found".
  const notFound = Boolean(
    world &&
    ((scope.kind === 'conversation' && !world.roomsById.has(scope.convId)) ||
      (scope.kind === 'project' && !world.zones.some((z) => z.kind === 'project' && z.id === scope.groupId)) ||
      (scope.kind === 'group' && !world.zones.some((z) => z.kind === 'group' && z.id === scope.groupId))),
  );

  const memberStateText = (state: VirtualOfficeRoom['agents'][number]['state']) => {
    if (state === 'working') return o.workingNow;
    if (state === 'needs-user') return o.needsDecision;
    if (state === 'done') return o.statusDone;
    if (state === 'error') return o.statusError;
    return o.statusIdle;
  };

  const titleHref =
    !notFound && world
      ? scope.kind === 'project'
        ? hashFor({ page: 'task', id: scope.groupId })
        : scope.kind === 'conversation'
          ? hashFor({ page: 'chat', id: scope.convId })
          : undefined
      : undefined;

  const inspectorMaxH = Math.max(136, Math.floor((bodyRef.current?.getBoundingClientRect().height ?? 560) - 110));
  const inspectorValueNow = Math.round(inspectorHeight ?? inspectorRef.current?.getBoundingClientRect().height ?? 220);

  return (
    <div className="vo-page">
      <header className="vo-head">
        <div className="vo-head-top" data-scope={scope.kind}>
          <div className="vo-head-title-block">
            {scope.kind !== 'all' && (
              <nav
                className="vo-breadcrumbs"
                aria-label={o.title}
                onWheel={(e) => {
                  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
                }}
              >
                <button type="button" className="vo-crumb" onClick={() => navigate({ page: 'office', scope: { kind: 'all' } })}>
                  <OfficeIcon size={14} />
                  <span>{o.title}</span>
                </button>
                {scope.kind === 'macro' && (
                  <>
                    <span className="vo-crumb-sep" aria-hidden="true">
                      ›
                    </span>
                    <span className="vo-crumb current">{scopeName}</span>
                  </>
                )}
                {scope.kind === 'project' && (
                  <>
                    <span className="vo-crumb-sep" aria-hidden="true">
                      ›
                    </span>
                    <button type="button" className="vo-crumb" onClick={() => onEnterMacro('projects')}>
                      {o.macroProjects}
                    </button>
                    <span className="vo-crumb-sep" aria-hidden="true">
                      ›
                    </span>
                    <span className="vo-crumb current">
                      {o.projectSuite} · {scopeName}
                    </span>
                  </>
                )}
                {scope.kind === 'group' && (
                  <>
                    <span className="vo-crumb-sep" aria-hidden="true">
                      ›
                    </span>
                    <button type="button" className="vo-crumb" onClick={() => onEnterMacro('groups')}>
                      {o.macroGroups}
                    </button>
                    <span className="vo-crumb-sep" aria-hidden="true">
                      ›
                    </span>
                    <span className="vo-crumb current">
                      {o.groupWing} · {scopeName}
                    </span>
                  </>
                )}
                {scope.kind === 'conversation' && sliced?.parentZone && (
                  <>
                    <span className="vo-crumb-sep" aria-hidden="true">
                      ›
                    </span>
                    {sliced.parentZone.kind === 'other' ? (
                      <button type="button" className="vo-crumb" onClick={() => onEnterMacro('standalone')}>
                        {o.macroStandalone}
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="vo-crumb"
                          onClick={() => onEnterMacro(sliced.parentZone!.kind === 'project' ? 'projects' : 'groups')}
                        >
                          {sliced.parentZone.kind === 'project' ? o.macroProjects : o.macroGroups}
                        </button>
                        <span className="vo-crumb-sep" aria-hidden="true">
                          ›
                        </span>
                        <button type="button" className="vo-crumb" onClick={() => onEnterZone(sliced.parentZone!)}>
                          {sliced.parentZone.name}
                        </button>
                      </>
                    )}
                    <span className="vo-crumb-sep" aria-hidden="true">
                      ›
                    </span>
                    <span className="vo-crumb current">{scopeName}</span>
                  </>
                )}
              </nav>
            )}

            <div className="vo-title-row">
              <h1 className="vo-title-heading">
                {titleHref ? (
                  <a className="vo-title-link" href={titleHref} title={scope.kind === 'project' ? t.taskGroup.board : o.openChat}>
                    <span className="vo-title-link-text">{scopeName}</span>
                    <ArrowUpRightIcon size={16} />
                  </a>
                ) : (
                  <>
                    {scope.kind === 'all' && <OfficeIcon size={20} />}
                    <span>{scope.kind === 'all' ? o.title : scopeName}</span>
                  </>
                )}
              </h1>
              {sliced && (
                <span className="vo-stats">
                  {o.stats(sliced.summary.totalRooms, sliced.summary.workingRooms, sliced.summary.needsUserRooms)}
                </span>
              )}
            </div>
            <p className="vo-head-subtitle muted small">
              {buildingPlan?.multiFloor
                ? effectiveFloorNumber === null
                  ? o.buildingHint(
                      buildingPlan.floors.length,
                      buildingPlan.maxRoomsPerFloor,
                      Boolean(buildingPlan.floors[0]?.sliced.showLounge),
                    )
                  : o.floorHint(
                      effectiveFloorNumber,
                      buildingPlan.floors.length,
                      currentFloor?.sliced.summary.totalRooms ?? 0,
                      buildingPlan.summary.totalRooms,
                    )
                : scope.kind === 'all'
                  ? o.allHint
                  : o.subsetHint(scopeName)}
            </p>
          </div>

          <div className="vo-head-controls">
            <div className="vo-scope-select-wrap">
              <select
                className="vo-scope-select"
                aria-label={o.title}
                value={scopeSelectValue}
                onChange={(e) => onScopeSelect(e.target.value)}
              >
                {scope.kind === 'conversation' && (
                  <option value={`conv:${scope.convId}`} hidden>
                    {scopeName}
                  </option>
                )}
                <option value="all">{o.allSpace}</option>
                <option value="macro:projects">{o.macroProjects}</option>
                <option value="macro:groups">{o.macroGroups}</option>
                <option value="macro:standalone">{o.macroStandalone}</option>
                {projectZones.length > 0 && (
                  <optgroup label={o.projectSuite}>
                    {projectZones.map((z) => (
                      <option key={z.id} value={`project:${z.id}`}>
                        {z.name} ({z.rooms.length})
                      </option>
                    ))}
                  </optgroup>
                )}
                {groupZones.length > 0 && (
                  <optgroup label={o.groupWing}>
                    {groupZones.map((z) => (
                      <option key={z.id} value={`group:${z.id}`}>
                        {z.name} ({z.rooms.length})
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              <span className="vo-scope-select-chevron" aria-hidden="true">
                <ChevronIcon size={14} />
              </span>
            </div>

            {scope.kind !== 'conversation' && (
              <div className="vo-filter-group" role="radiogroup" aria-label={o.title}>
                {(['all', 'working', 'needs-user'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    role="radio"
                    aria-checked={filter === f}
                    className={`vo-filter-btn${filter === f ? ' on' : ''}${f === 'needs-user' ? ' is-warn' : ''}`}
                    onClick={() => setFilter(f)}
                  >
                    {f === 'all' ? o.filterAll : f === 'working' ? o.filterWorking : o.filterNeedsUser}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </header>

      <div ref={bodyRef} className={`vo-body${resizingInspector ? ' is-resizing-inspector' : ''}`}>
        <div className="vo-main">
          {!snapshot && !error ? (
            <div className="vo-empty">
              <Loading page />
            </div>
          ) : error ? (
            <div className="vo-empty">
              <p className="danger-text">{error}</p>
              <button type="button" className="ghost small-button" onClick={() => void load()}>
                {o.refresh}
              </button>
            </div>
          ) : notFound ? (
            <div className="vo-empty">
              <p>{o.notFound}</p>
              <button type="button" className="primary small-button" onClick={() => navigate({ page: 'office', scope: { kind: 'all' } })}>
                {o.jumpAll}
              </button>
            </div>
          ) : (
            sliced &&
            buildingPlan &&
            (buildingPlan.multiFloor && effectiveFloorNumber === null ? (
              <VirtualOfficeBuildingOverview
                plan={buildingPlan}
                onSelectFloor={(floor) => {
                  setSelectedRoomId(undefined);
                  setActiveFloor(floor);
                }}
              />
            ) : (
              <>
                {buildingPlan.multiFloor && effectiveFloorNumber !== null && (
                  <VirtualOfficeFloorBar
                    plan={buildingPlan}
                    activeFloor={effectiveFloorNumber}
                    onSelectFloor={(floor) => {
                      setSelectedRoomId(undefined);
                      setActiveFloor(floor);
                    }}
                    onBackToOverview={() => {
                      setSelectedRoomId(undefined);
                      setActiveFloor(null);
                    }}
                  />
                )}
                {stageSliced && (
                  <VirtualOfficeStage
                    sliced={stageSliced}
                    providers={providers}
                    selectedRoomId={selectedRoom?.id}
                    floorKey={effectiveFloorNumber ?? undefined}
                    onSelectRoom={(room) => setSelectedRoomId(room.id)}
                    onOpenRoom={(room) => navigate({ page: 'chat', id: room.id })}
                    onEnterZone={onEnterZone}
                    onEnterMacro={onEnterMacro}
                    variant="full"
                    emptyMessage={filter !== 'all' ? o.emptyFiltered : o.empty}
                  />
                )}
              </>
            ))
          )}
        </div>

        {selectedRoom && (
          <aside
            ref={inspectorRef}
            className={`vo-inspector${resizingInspector ? ' is-resizing' : ''}`}
            aria-label={o.inspectorTitle}
            style={inspectorHeight !== null ? ({ '--vo-inspector-h': `${inspectorHeight}px` } as CSSProperties) : undefined}
          >
            <div
              className="vo-inspector-resize"
              role="separator"
              aria-orientation="horizontal"
              aria-label={o.resizeInspector}
              aria-valuemin={136}
              aria-valuemax={inspectorMaxH}
              aria-valuenow={inspectorValueNow}
              tabIndex={0}
              onPointerDown={onInspectorResizeDown}
              onPointerMove={onInspectorResizeMove}
              onPointerUp={onInspectorResizeEnd}
              onPointerCancel={onInspectorResizeEnd}
              onKeyDown={onInspectorResizeKeyDown}
              onDoubleClick={() => setInspectorHeight(null)}
            >
              <span className="vo-inspector-grip" aria-hidden="true" />
            </div>
            <div className="vo-inspector-head">
              <h2 title={selectedRoom.title}>{selectedRoom.title}</h2>
              <button type="button" className="ghost small-button" onClick={() => setSelectedRoomId(undefined)}>
                {o.closeInspector}
              </button>
            </div>

            <div className="vo-inspector-body">
              <div className="vo-inspector-badges">
                {selectedZone && (
                  <span className="badge">
                    {selectedZone.kind === 'project'
                      ? `${o.projectSuite} · ${selectedZone.name}`
                      : selectedZone.kind === 'group'
                        ? `${o.groupWing} · ${selectedZone.name}`
                        : o.openStudio}
                  </span>
                )}
                <span className="badge">{t.modes[selectedRoom.mode].label}</span>
                <span className="badge">{o.memberCount(selectedRoom.agents.length)}</span>
              </div>

              {selectedRoom.attention && (
                <div className="vo-inspector-attention">
                  <strong>{o.needsDecision}</strong> · {o.attention[selectedRoom.attention]}
                </div>
              )}

              {selectedRoom.taskPurpose && (
                <p className="muted small" style={{ margin: 0 }}>
                  {selectedRoom.taskPurpose}
                </p>
              )}

              {selectedRoom.agents.length === 0 ? (
                <p className="muted small" style={{ margin: 0 }}>
                  {o.noAgents}
                </p>
              ) : (
                <ul className="vo-inspector-members">
                  {selectedRoom.agents.map((a) => (
                    <li key={a.id} className="vo-inspector-member">
                      <div className="vo-inspector-member-left">
                        <MemberIdentity
                          target={{
                            provider: a.provider,
                            name: a.name,
                            role: a.role,
                            isLead: a.isLead,
                            providers,
                          }}
                          size="sm"
                          as="strong"
                        />
                        {a.activity && <span className="vo-inspector-member-activity">{a.activity}</span>}
                      </div>
                      <span className={`vo-inspector-state is-${a.state}`}>{memberStateText(a.state)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="vo-inspector-actions">
              {scope.kind !== 'conversation' && (
                <button
                  type="button"
                  className="ghost small-button"
                  onClick={() => navigate({ page: 'office', scope: { kind: 'conversation', convId: selectedRoom.id } })}
                >
                  {o.enterRoom}
                </button>
              )}
              <a className="primary small-button" href={hashFor({ page: 'chat', id: selectedRoom.id })}>
                <span>{o.openChat}</span>
                <ArrowUpRightIcon size={14} />
              </a>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
