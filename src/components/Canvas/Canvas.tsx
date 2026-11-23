import { useEffect, useRef, useState } from 'react';
import {
  STANDARD_PARENT_CHILD_SUBTYPES,
  SECONDARY_PARENT_SUBTYPES,
} from '../../services/relationKinds';
import {
  COLLISION_TOLERANCE,
  GRID_SIZE,
  MARRIAGE_SUBTYPE_SET,
  SHAPE_HALF,
  clampZoom,
  pointInPolygon,
  snapToGrid,
  useGenogramStore,
} from '../../store/genogramStore';
import type {
  ConnectorTarget,
  Genogram,
  Line as LineType,
  NetworkUnit,
  Person,
} from '../../types/genogram';
import PersonShape from './PersonShape';
import Line from './Line';
import { UNIT_HALF_H, UNIT_HALF_W } from './unitBox';
import SmallArrows from './SmallArrows';
import MarriageGroup from './MarriageGroup';
import { type ChildBundle, computeForkGeometry, computeMarriageRoute, type MarriageRoute, type Seg, topEdgeY, bandHitsZone, personZone, marriageBusBase } from './forkGeometry';
import NetworkUnitShape from './NetworkUnitShape';
import EcosystemPolygon from './EcosystemPolygon';
import HouseholdPolygon from './HouseholdPolygon';
import { resolveArrowDrop, type ArrowDir } from '../../services/arrowDrop';
import TwinDialog from './TwinDialog';
import { useT } from '../../i18n';
import { marriageOrderBadges } from '../../services/marriageOrder';
import { appliedOffset, circlesToCarry, type CarriedCircles } from '../../services/groupMove';
import { wheelPanDelta, zoomAtPoint } from '../../services/viewMath';
import { appendStrokePoint, isClosedStroke, strokePreviewPath, strokeToZone } from '../../services/penShape';

type DragState =
  | {
      mode: 'person';
      personIds: string[];
      startX: number;
      startY: number;
      origPositions: { id: string; x: number; y: number }[];
      origUnitPositions: { id: string; x: number; y: number }[];
      /** 群組拖曳時跟著走的圈(原始頂點) */
      carried: CarriedCircles;
      pointerId: number;
      moved: boolean;
    }
  | {
      mode: 'marquee';
      startX: number;
      startY: number;
      currentX: number;
      currentY: number;
      pointerId: number;
    }
  | {
      mode: 'pan';
      startClientX: number;
      startClientY: number;
      startPanX: number;
      startPanY: number;
      pointerId: number;
    };

type LineDragEntry = { lineId: string; end: 'from' | 'to' };

type HandleDragState = {
  drags: LineDragEntry[];
  currentX: number;
  currentY: number;
  pointerId: number;
};

// v1.1 改用 store 的共用常數(包含全 14 種婚姻 subType,新增不會漏)
const MARRIAGE_SUBTYPES = MARRIAGE_SUBTYPE_SET;
const BIO_SUBTYPES = STANDARD_PARENT_CHILD_SUBTYPES;
const DRAG_THRESHOLD = 5;

function distToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(
    0,
    Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2),
  );
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  return Math.hypot(px - cx, py - cy);
}

// 線段相交判斷(共線/端點接觸不算 — 用 strict CCW)
function segmentsIntersect(
  a1: { x: number; y: number },
  a2: { x: number; y: number },
  b1: { x: number; y: number },
  b2: { x: number; y: number },
): boolean {
  const ccw = (
    A: { x: number; y: number },
    B: { x: number; y: number },
    C: { x: number; y: number },
  ) => (C.y - A.y) * (B.x - A.x) > (B.y - A.y) * (C.x - A.x);
  return (
    ccw(a1, b1, b2) !== ccw(a2, b1, b2) &&
    ccw(a1, a2, b1) !== ccw(a1, a2, b2)
  );
}

// 多邊形是否為「簡單多邊形」(無自相交);相鄰邊與閉合邊不檢查
function isSimplePolygon(pts: { x: number; y: number }[]): boolean {
  const n = pts.length;
  if (n < 4) return true;
  for (let i = 0; i < n; i++) {
    const a1 = pts[i];
    const a2 = pts[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      // 跳過閉合邊接到第一邊
      if (i === 0 && j === n - 1) continue;
      const b1 = pts[j];
      const b2 = pts[(j + 1) % n];
      if (segmentsIntersect(a1, a2, b1, b2)) return false;
    }
  }
  return true;
}

// 人是否壓到線(排除自己是端點的線)
function personHitsLine(
  person: Person,
  line: LineType,
  persons: Person[],
): boolean {
  if (line.fromPersonId === person.id || line.toPersonId === person.id) {
    return false;
  }
  const from = persons.find((p) => p.id === line.fromPersonId);
  const to = persons.find((p) => p.id === line.toPersonId);
  if (!from || !to) return false;
  const halfSize = person.shape === 'institution' ? UNIT_HALF_W : SHAPE_HALF;
  return (
    distToSegment(
      person.position.x,
      person.position.y,
      from.position.x,
      from.position.y,
      to.position.x,
      to.position.y,
    ) <
    halfSize * 0.7
  );
}

export default function Canvas() {
  const t = useT();
  const currentCase = useGenogramStore((s) => s.currentCase);
  const selectedPersonIds = useGenogramStore((s) => s.selectedPersonIds);
  const selectedLineIds = useGenogramStore((s) => s.selectedLineIds);
  const selectPerson = useGenogramStore((s) => s.selectPerson);
  const togglePersonSelection = useGenogramStore(
    (s) => s.togglePersonSelection,
  );
  const selectPersons = useGenogramStore((s) => s.selectPersons);
  const selectLine = useGenogramStore((s) => s.selectLine);
  const selectLines = useGenogramStore((s) => s.selectLines);
  const updateLineEndpoint = useGenogramStore((s) => s.updateLineEndpoint);
  // 拖萬用接點:改用 addSecondaryParentsFromMarriage / addSecondaryParentFromPerson
  // 把新加的父母設成次要(虛線+縮人);使用者雙擊虛線循環會自動 mutex 升為主要
  const addSecondaryParentsFromMarriage = useGenogramStore(
    (s) => s.addSecondaryParentsFromMarriage,
  );
  const addSecondaryParentFromPerson = useGenogramStore(
    (s) => s.addSecondaryParentFromPerson,
  );
  const cycleLineSubType = useGenogramStore((s) => s.cycleLineSubType);
  const clearSelection = useGenogramStore((s) => s.clearSelection);
  const movePerson = useGenogramStore((s) => s.movePerson);
  const commitMoveHistory = useGenogramStore((s) => s.commitMoveHistory);
  const placeCarriedCircles = useGenogramStore((s) => s.placeCarriedCircles);
  const cycleShape = useGenogramStore((s) => s.cycleShape);
  const removePersons = useGenogramStore((s) => s.removePersons);
  const removeLine = useGenogramStore((s) => s.removeLine);
  const removeLines = useGenogramStore((s) => s.removeLines);
  const removeNetworkUnit = useGenogramStore((s) => s.removeNetworkUnit);
  const removeNetworkUnits = useGenogramStore((s) => s.removeNetworkUnits);
  const expandChildFromMarriage = useGenogramStore(
    (s) => s.expandChildFromMarriage,
  );
  const expandTwinsFromMarriage = useGenogramStore(
    (s) => s.expandTwinsFromMarriage,
  );
  const expandTwinsFromPerson = useGenogramStore(
    (s) => s.expandTwinsFromPerson,
  );
  const [twinDialogTarget, setTwinDialogTarget] = useState<
    | { type: 'marriage'; id: string }
    | { type: 'person'; id: string }
    | null
  >(null);
  const moveNetworkUnit = useGenogramStore((s) => s.moveNetworkUnit);
  const selectedUnitIds = useGenogramStore((s) => s.selectedUnitIds);
  const selectUnit = useGenogramStore((s) => s.selectUnit);
  const selectUnits = useGenogramStore((s) => s.selectUnits);
  const selectPersonsAndUnits = useGenogramStore(
    (s) => s.selectPersonsAndUnits,
  );
  const drawMode = useGenogramStore((s) => s.drawMode);
  // 匯出圖片時不畫警示(警示是給編輯中的人看的,不屬於家系圖本身)
  const exporting = useGenogramStore((s) => s.exporting);
  const setDrawMode = useGenogramStore((s) => s.setDrawMode);
  const addEcosystem = useGenogramStore((s) => s.addEcosystem);
  const moveEcosystem = useGenogramStore((s) => s.moveEcosystem);
  const moveHousehold = useGenogramStore((s) => s.moveHousehold);
  const attachParents = useGenogramStore((s) => s.attachParents);
  const updateLine = useGenogramStore((s) => s.updateLine);
  const setHouseholdPointsTransient = useGenogramStore((s) => s.setHouseholdPointsTransient);
  const commitHouseholdEdit = useGenogramStore((s) => s.commitHouseholdEdit);

  // ==================== 「圈」的共用拖曳(1.5.0):生態圈與同住圈同一套 ====================
  type ZonePt = { x: number; y: number };
  /** 整圈平移:放手時有移動才提交一格歷史 */
  const startZoneDrag = (
    ev: React.PointerEvent,
    move: (dx: number, dy: number) => void,
    commit: () => void,
  ) => {
    const startClientX = ev.clientX;
    const startClientY = ev.clientY;
    const pointerId = ev.pointerId;
    let lastDX = 0;
    let lastDY = 0;
    const onMove = (me: PointerEvent) => {
      if (me.pointerId !== pointerId) return;
      const dx = snapToGrid((me.clientX - startClientX) / viewZoom);
      const dy = snapToGrid((me.clientY - startClientY) / viewZoom);
      if (dx !== lastDX || dy !== lastDY) {
        move(dx - lastDX, dy - lastDY);
        lastDX = dx;
        lastDY = dy;
      }
    };
    const onUp = (me: PointerEvent) => {
      if (me.pointerId !== pointerId) return;
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      if (lastDX !== 0 || lastDY !== 0) commit();
    };
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
  };
  /** 頂點拖曳:鄰邊維持直角;自相交就黏在最後合法位置;放手 snap 後提交 */
  const startZoneVertexDrag = (
    ev: React.PointerEvent,
    orig: ZonePt[],
    vIdx: number,
    setTransient: (pts: ZonePt[]) => void,
    commit: () => void,
  ) => {
    const pointerId = ev.pointerId;
    let lastValidPoints = orig;
    const reshape = (newX: number, newY: number) => {
      const n = orig.length;
      const prevIdx = (vIdx - 1 + n) % n;
      const nextIdx = (vIdx + 1) % n;
      const oldV = orig[vIdx];
      const prev = orig[prevIdx];
      const next = orig[nextIdx];
      const newPoints = orig.map((p) => ({ ...p }));
      newPoints[vIdx] = { x: newX, y: newY };
      if (prev.y === oldV.y) newPoints[prevIdx] = { x: prev.x, y: newY };
      else if (prev.x === oldV.x) newPoints[prevIdx] = { x: newX, y: prev.y };
      if (next.y === oldV.y) newPoints[nextIdx] = { x: next.x, y: newY };
      else if (next.x === oldV.x) newPoints[nextIdx] = { x: newX, y: next.y };
      return newPoints;
    };
    const onMove = (me: PointerEvent) => {
      if (me.pointerId !== pointerId) return;
      const local = toSvgPoint(me.clientX, me.clientY);
      const candidate = reshape(local.x, local.y);
      if (isSimplePolygon(candidate)) {
        lastValidPoints = candidate;
        setTransient(candidate);
      }
    };
    const onUp = (me: PointerEvent) => {
      if (me.pointerId !== pointerId) return;
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      const local = toSvgPoint(me.clientX, me.clientY);
      const snapped = reshape(snapToGrid(local.x), snapToGrid(local.y));
      const final = isSimplePolygon(snapped) ? snapped : lastValidPoints;
      setTransient(final);
      commit();
    };
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
  };
  /** 邊把手推拉:整條邊平移;放手 snap 後提交 */
  const startZoneEdgeDrag = (
    ev: React.PointerEvent,
    orig: ZonePt[],
    edgeIdx: number,
    setTransient: (pts: ZonePt[]) => void,
    commit: () => void,
  ) => {
    const pointerId = ev.pointerId;
    const a = orig[edgeIdx];
    const b = orig[(edgeIdx + 1) % orig.length];
    const horizontal = a.y === b.y;
    const startClientX = ev.clientX;
    const startClientY = ev.clientY;
    let lastValidPoints = orig;
    const reshape = (delta: number) => {
      const i = edgeIdx;
      const j = (edgeIdx + 1) % orig.length;
      const newPoints = orig.map((p) => ({ ...p }));
      if (horizontal) {
        newPoints[i] = { x: a.x, y: a.y + delta };
        newPoints[j] = { x: b.x, y: b.y + delta };
      } else {
        newPoints[i] = { x: a.x + delta, y: a.y };
        newPoints[j] = { x: b.x + delta, y: b.y };
      }
      return newPoints;
    };
    const onMove = (me: PointerEvent) => {
      if (me.pointerId !== pointerId) return;
      const dx = (me.clientX - startClientX) / viewZoom;
      const dy = (me.clientY - startClientY) / viewZoom;
      const candidate = reshape(horizontal ? dy : dx);
      if (isSimplePolygon(candidate)) {
        lastValidPoints = candidate;
        setTransient(candidate);
      }
    };
    const onUp = (me: PointerEvent) => {
      if (me.pointerId !== pointerId) return;
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      const dx = (me.clientX - startClientX) / viewZoom;
      const dy = (me.clientY - startClientY) / viewZoom;
      const snapped = horizontal ? snapToGrid(dy) : snapToGrid(dx);
      const candidate = reshape(snapped);
      const final = isSimplePolygon(candidate) ? candidate : lastValidPoints;
      setTransient(final);
      commit();
    };
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
  };
  const editingEcosystemId = useGenogramStore((s) => s.editingEcosystemId);
  const editingHouseholdId = useGenogramStore((s) => s.editingHouseholdId);
  const setEditingHousehold = useGenogramStore((s) => s.setEditingHousehold);
  const setEditingEcosystem = useGenogramStore((s) => s.setEditingEcosystem);
  const setEcosystemPointsTransient = useGenogramStore(
    (s) => s.setEcosystemPointsTransient,
  );
  const commitEcosystemEdit = useGenogramStore((s) => s.commitEcosystemEdit);
  const addConnector = useGenogramStore((s) => s.addConnector);
  const setConnectorSubType = useGenogramStore((s) => s.setConnectorSubType);
  const findUnitConnectorByPerson = useGenogramStore(
    (s) => s.findUnitConnectorByPerson,
  );
  const removeConnector = useGenogramStore((s) => s.removeConnector);
  const updateConnectorTarget = useGenogramStore(
    (s) => s.updateConnectorTarget,
  );
  // 連線拖曳預覽:connectorId=null 表示新建中
  const [connectorDrag, setConnectorDrag] = useState<{
    unitId: string;
    connectorId: string | null;
    x: number;
    y: number;
  } | null>(null);
  // 人物 ▲ 拖曳預覽:從 fromPersonId 拉一條「未明家人」線
  // 婚姻線橫桿把手拖曳(1.5.0):拖曳中的暫時偏移;放手寫進 visual.trunkOffset
  const [busDrag, setBusDrag] = useState<{ lineId: string; dy: number; barStartY: number; busY0: number } | null>(null);
  const [unknownFamilyDrag, setUnknownFamilyDrag] = useState<{
    fromPersonId: string;
    fromX: number;
    fromY: number;
    x: number;
    y: number;
  } | null>(null);
  // 選中的 connector(短按時設定 → 顯示 ×;最多一個)
  const selectedConnector = useGenogramStore((s) => s.selectedConnector);
  const setSelectedConnector = useGenogramStore(
    (s) => s.setSelectedConnector,
  );

  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const [marquee, setMarquee] = useState<
    { x: number; y: number; w: number; h: number } | null
  >(null);
  const [handleDrag, setHandleDrag] = useState<HandleDragState | null>(null);
  // 拖曳開始時的個案快照 — pointerup 補記一格復原(#123)
  const dragStartCaseRef = useRef<Genogram | null>(null);
  // pan 進行中(游標樣式用 — render 不能讀 dragRef,改用 state)
  const [panningUI, setPanningUI] = useState(false);

  // 畫筆繪製中的 path(即時預覽用)
  const [drawPath, setDrawPath] = useState<{ x: number; y: number }[]>([]);
  // 同一份路徑放 ref:放開時直接讀,不在 setState 裡做新增(StrictMode 會跑兩次)
  const drawPathRef = useRef<{ x: number; y: number }[]>([]);
  const drawPointerIdRef = useRef<number | null>(null);

  // Tab2 關係線 pending mode(點按鈕 → 等使用者點下一人完成)
  const pendingRelation = useGenogramStore((s) => s.pendingRelation);
  const setPendingRelation = useGenogramStore((s) => s.setPendingRelation);
  const createRelationLine = useGenogramStore((s) => s.createRelationLine);
  // v1.1: Tab2 婚姻線 pending mode
  const pendingMember = useGenogramStore((s) => s.pendingMember);
  const setPendingMember = useGenogramStore((s) => s.setPendingMember);
  const createMarriageLine = useGenogramStore((s) => s.createMarriageLine);
  const inspectorTarget = useGenogramStore((s) => s.inspectorTarget);

  // 切換個案時自動把畫面置中到內容中心(保留目前 zoom)
  const centerViewOnContent = useGenogramStore((s) => s.centerViewOnContent);
  const caseId = currentCase?.id;
  useEffect(() => {
    if (!caseId) return;
    // 等 DOM 一輪確保 svgRef 父容器已渲染
    const id = window.setTimeout(() => {
      const parent = svgRef.current?.parentElement;
      if (!parent) return;
      const r = parent.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        centerViewOnContent(r.width, r.height);
      }
    }, 0);
    return () => window.clearTimeout(id);
  }, [caseId, centerViewOnContent]);

  // 畫筆模式:Esc 取消
  useEffect(() => {
    if (!drawMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        drawPointerIdRef.current = null;
        drawPathRef.current = [];
        setDrawPath([]);
        setDrawMode(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawMode, setDrawMode]);

  // 生態圈編輯模式:Esc 退出
  useEffect(() => {
    if (!editingEcosystemId && !editingHouseholdId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (editingEcosystemId) setEditingEcosystem(null);
      if (editingHouseholdId) setEditingHousehold(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editingEcosystemId, editingHouseholdId, setEditingEcosystem, setEditingHousehold]);

  // Tab2 關係線 pending mode:Esc 取消
  useEffect(() => {
    if (!pendingRelation) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPendingRelation(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pendingRelation, setPendingRelation]);

  // v1.1: 婚姻線 pending mode — Esc 取消
  useEffect(() => {
    if (!pendingMember) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPendingMember(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pendingMember, setPendingMember]);

  // ==================== Pan / Zoom ====================
  const viewPan = useGenogramStore((s) => s.viewPan);
  const viewZoom = useGenogramStore((s) => s.viewZoom);
  const setViewPan = useGenogramStore((s) => s.setViewPan);
  const [spaceHeld, setSpaceHeld] = useState(false);

  // 追蹤 Space 鍵（按住 Space 可用左鍵拖移畫布）
  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      const t = e.target as HTMLElement | null;
      if (
        t &&
        (t.tagName === 'INPUT' ||
          t.tagName === 'TEXTAREA' ||
          t.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      setSpaceHeld(true);
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false);
    };
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
    };
  }, []);

  // 滾輪/觸控板(Figma 式):一般滾動 = 平移畫面;⌘/Ctrl + 滾輪 = 以游標為中心縮放。
  // Chrome/Edge/Firefox 的觸控板捏合會送 ctrlKey=true 的 wheel,所以捏合自然是縮放
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = svg.getBoundingClientRect();
      const state = useGenogramStore.getState();
      const pan = state.viewPan;
      const zoom = state.viewZoom;
      if (e.ctrlKey || e.metaKey) {
        // Safari 捏合期間若也送 ctrl+wheel,交給 gesture 事件處理,避免縮放兩次
        if (gestureActive) return;
        const screenX = e.clientX - rect.left;
        const screenY = e.clientY - rect.top;
        // trackpad 可能送很小的 deltaY,用 exp 讓手感一致
        const factor = Math.exp(-e.deltaY * 0.002);
        const newZoom = clampZoom(zoom * factor);
        if (newZoom === zoom) return;
        state.setView(zoomAtPoint(pan, zoom, newZoom, screenX, screenY), newZoom);
        return;
      }
      const { dx, dy } = wheelPanDelta(e, rect.height);
      if (dx === 0 && dy === 0) return;
      state.setViewPan(pan.x - dx, pan.y - dy);
    };
    // Safari(Mac 觸控板、iPad 外接觸控板)的捏合不送 wheel,而是 WebKit 專屬的 gesture 事件
    type WebKitGestureEvent = Event & { scale: number; clientX: number; clientY: number };
    let gestureStartZoom = 1;
    let gestureActive = false;
    const onGestureEnd = () => {
      gestureActive = false;
    };
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      gestureActive = true;
      gestureStartZoom = useGenogramStore.getState().viewZoom;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      // 觸控螢幕的雙指捏合由下方 touch 事件處理,這裡不重複縮放
      if (pinchPrevDistance !== 0) return;
      const ge = e as WebKitGestureEvent;
      const rect = svg.getBoundingClientRect();
      const state = useGenogramStore.getState();
      const zoom = state.viewZoom;
      const newZoom = clampZoom(gestureStartZoom * ge.scale);
      if (newZoom === zoom) return;
      state.setView(
        zoomAtPoint(state.viewPan, zoom, newZoom, ge.clientX - rect.left, ge.clientY - rect.top),
        newZoom,
      );
    };
    svg.addEventListener('wheel', onWheel, { passive: false });

    // ===== 觸控 pinch 縮放(雙指)=====
    let pinchPrevDistance = 0;
    let pinchPrevCenter = { x: 0, y: 0 };
    const dist = (a: Touch, b: Touch) =>
      Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    const center = (a: Touch, b: Touch) => ({
      x: (a.clientX + b.clientX) / 2,
      y: (a.clientY + b.clientY) / 2,
    });
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        e.preventDefault();
        pinchPrevDistance = dist(e.touches[0], e.touches[1]);
        pinchPrevCenter = center(e.touches[0], e.touches[1]);
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 2 || pinchPrevDistance === 0) return;
      e.preventDefault();
      const newDist = dist(e.touches[0], e.touches[1]);
      const newCenter = center(e.touches[0], e.touches[1]);
      const rect = svg.getBoundingClientRect();
      const screenX = newCenter.x - rect.left;
      const screenY = newCenter.y - rect.top;
      const state = useGenogramStore.getState();
      const pan = state.viewPan;
      const zoom = state.viewZoom;
      const svgX = (screenX - pan.x) / zoom;
      const svgY = (screenY - pan.y) / zoom;
      // pinch 縮放比例
      const factor = newDist / pinchPrevDistance;
      const newZoom = clampZoom(zoom * factor);
      // 中心點平移(讓 pinch 中心位置不變)
      const dx = newCenter.x - pinchPrevCenter.x;
      const dy = newCenter.y - pinchPrevCenter.y;
      const newPanX = screenX - svgX * newZoom + dx * 0.3;
      const newPanY = screenY - svgY * newZoom + dy * 0.3;
      state.setView({ x: newPanX, y: newPanY }, newZoom);
      pinchPrevDistance = newDist;
      pinchPrevCenter = newCenter;
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        pinchPrevDistance = 0;
      }
    };
    svg.addEventListener('touchstart', onTouchStart, { passive: false });
    svg.addEventListener('touchmove', onTouchMove, { passive: false });
    svg.addEventListener('touchend', onTouchEnd);
    svg.addEventListener('gesturestart', onGestureStart);
    svg.addEventListener('gesturechange', onGestureChange);
    svg.addEventListener('gestureend', onGestureEnd);

    return () => {
      svg.removeEventListener('wheel', onWheel);
      svg.removeEventListener('gesturestart', onGestureStart);
      svg.removeEventListener('gesturechange', onGestureChange);
      svg.removeEventListener('gestureend', onGestureEnd);
      svg.removeEventListener('touchstart', onTouchStart);
      svg.removeEventListener('touchmove', onTouchMove);
      svg.removeEventListener('touchend', onTouchEnd);
    };
  }, []);

  if (!currentCase) return null;

  // ==================== 聚合計算 ====================
  // 多段婚姻序號(1.6.1)
  const marriageBadges = marriageOrderBadges(currentCase.persons, currentCase.lines);
  const marriageLines = currentCase.lines.filter((l) =>
    MARRIAGE_SUBTYPES.has(l.subType),
  );
  // 出養線不進 T 字聚合(獨立渲染)
  const bioLines = currentCase.lines.filter(
    (l) => BIO_SUBTYPES.has(l.subType) && l.subType !== 'placed-out',
  );

  const aggregatedBioIds = new Set<string>();
  const marriageGroups: {
    marriage: LineType;
    a: Person;
    b: Person;
    childBundles: ChildBundle[];
  }[] = [];

  for (const m of marriageLines) {
    const a = currentCase.persons.find((p) => p.id === m.fromPersonId);
    const b = currentCase.persons.find((p) => p.id === m.toPersonId);
    if (!a || !b) continue;

    const commonChildren: ChildBundle[] = [];
    for (const person of currentCase.persons) {
      const bioFromA = bioLines.find(
        (l) => l.fromPersonId === a.id && l.toPersonId === person.id,
      );
      const bioFromB = bioLines.find(
        (l) => l.fromPersonId === b.id && l.toPersonId === person.id,
      );
      if (bioFromA && bioFromB) {
        commonChildren.push({ child: person, bioFromA, bioFromB });
        aggregatedBioIds.add(bioFromA.id);
        aggregatedBioIds.add(bioFromB.id);
      }
    }
    marriageGroups.push({ marriage: m, a, b, childBundles: commonChildren });
  }

  const aggregatedMarriageIds = new Set(marriageLines.map((l) => l.id));
  // placed-out 獨立處理:從 child-edge 10px 外 → 生父母(或其婚姻中點)
  const placedOutLines = currentCase.lines.filter(
    (l) => l.subType === 'placed-out',
  );
  const placedOutIds = new Set(placedOutLines.map((l) => l.id));
  const looseLines = currentCase.lines.filter(
    (l) =>
      !aggregatedBioIds.has(l.id) &&
      !aggregatedMarriageIds.has(l.id) &&
      !placedOutIds.has(l.id),
  );

  // 把配對成「夫妻同時出養同一個孩子」的兩條 placed-out 合併成一條(指向婚姻中點)
  type PlacedOutRender = {
    lineIds: string[]; // 代表的 line id(選第一個給 hit area)
    child: Person;
    targetX: number;
    targetY: number;
  };
  const placedOutRenders: PlacedOutRender[] = [];
  const seenCouple = new Set<string>();
  for (const bio of placedOutLines) {
    const child = currentCase.persons.find((p) => p.id === bio.toPersonId);
    const parent = currentCase.persons.find((p) => p.id === bio.fromPersonId);
    if (!child || !parent) continue;
    // 找此父/母的婚姻
    const marriage = marriageLines.find(
      (m) =>
        m.fromPersonId === parent.id || m.toPersonId === parent.id,
    );
    if (marriage) {
      const otherParentId =
        marriage.fromPersonId === parent.id
          ? marriage.toPersonId
          : marriage.fromPersonId;
      const partnerBio = placedOutLines.find(
        (b) =>
          b.fromPersonId === otherParentId && b.toPersonId === child.id,
      );
      if (partnerBio) {
        // 夫妻雙方都有出養給這個孩子 → 合併成一條到婚姻中點
        const key = `${child.id}_${marriage.id}`;
        if (seenCouple.has(key)) continue;
        seenCouple.add(key);
        const p2 = currentCase.persons.find((p) => p.id === otherParentId);
        if (!p2) continue;
        placedOutRenders.push({
          lineIds: [bio.id, partnerBio.id],
          child,
          targetX: (parent.position.x + p2.position.x) / 2,
          targetY: (parent.position.y + p2.position.y) / 2,
        });
        continue;
      }
    }
    // 單親/未婚 → 連到該父母的位置
    placedOutRenders.push({
      lineIds: [bio.id],
      child,
      targetX: parent.position.x,
      targetY: parent.position.y,
    });
  }

  // ==================== 碰撞偵測(用於紅色警示邊框) ====================
  const collidingPersonIds = new Set<string>();
  {
    const ps = currentCase.persons;
    // 人 vs 人
    for (let i = 0; i < ps.length; i++) {
      for (let j = i + 1; j < ps.length; j++) {
        const a = ps[i];
        const b = ps[j];
        if (
          Math.abs(a.position.x - b.position.x) < COLLISION_TOLERANCE &&
          Math.abs(a.position.y - b.position.y) < COLLISION_TOLERANCE
        ) {
          collidingPersonIds.add(a.id);
          collidingPersonIds.add(b.id);
        }
      }
    }
    // 人 vs 線:在婚姻線走法算完之後才判(見下方 marriageRoutes),U 型的線要用橫桿判,不是兩端直線
  }
  const collidingUnitIds = new Set<string>();
  {
    const us = currentCase.networkUnits ?? [];
    // 單位 ↔ 單位
    for (let i = 0; i < us.length; i++) {
      for (let j = i + 1; j < us.length; j++) {
        const a = us[i];
        const b = us[j];
        if (
          Math.abs(a.position.x - b.position.x) < 80 &&
          Math.abs(a.position.y - b.position.y) < 40
        ) {
          collidingUnitIds.add(a.id);
          collidingUnitIds.add(b.id);
        }
      }
    }
    // 人 ↔ 單位(AABB 重疊;單位尺寸來自 unitBox.ts 單一來源)
    const ps = currentCase.persons;
    for (const u of us) {
      if (!u.isActive) continue;
      const ux1 = u.position.x - UNIT_HALF_W;
      const ux2 = u.position.x + UNIT_HALF_W;
      const uy1 = u.position.y - UNIT_HALF_H;
      const uy2 = u.position.y + UNIT_HALF_H;
      for (const p of ps) {
        const ph =
          p.shape === 'institution' ? UNIT_HALF_W : SHAPE_HALF;
        const phh =
          p.shape === 'institution' ? UNIT_HALF_H : SHAPE_HALF;
        const px1 = p.position.x - ph;
        const px2 = p.position.x + ph;
        const py1 = p.position.y - phh;
        const py2 = p.position.y + phh;
        if (px1 < ux2 && px2 > ux1 && py1 < uy2 && py2 > uy1) {
          collidingPersonIds.add(p.id);
          collidingUnitIds.add(u.id);
        }
      }
    }
  }

  // 婚姻線走法(1.5.0):直線會穿過別人 → U 型;使用者拖過把手的偏移(visual.trunkOffset)一併算進去
  const marriageRoutes = new Map<string, MarriageRoute>();
  const busBaseById = new Map<string, number>();
  {
    // 兩條 U 型橫桿在同一高度、x 範圍重疊 → 後算的往下錯 1/4 格(使用者拖過把手的不動)
    const placedBuses: { x1: number; x2: number; y: number }[] = [];
    const ordered = [...marriageGroups].sort(
      (p, q) => Math.min(p.a.position.x, p.b.position.x) - Math.min(q.a.position.x, q.b.position.x),
    );
    for (const g of ordered) {
      // 障礙 = 別人;自己的子女不算(不然橫桿會被自己的子女往下推,fork 反而畫穿子女)
      const ownChildren = new Set(g.childBundles.map((cb) => cb.child.id));
      const others = currentCase.persons.filter(
        (p) => p.id !== g.a.id && p.id !== g.b.id && !ownChildren.has(p.id),
      );
      const geo0 = computeForkGeometry(g.a, g.b, g.childBundles);
      const maxBusY = geo0.hasChildren ? geo0.minChildTop - GRID_SIZE : undefined;
      const yHi = Math.max(g.a.position.y, g.b.position.y);
      // 把手拖曳中:橫桿跟著指標(不能高於符號底邊);換算成相對於「無偏移路線」的偏移量
      let manual = g.marriage.visual?.trunkOffset ?? 0;
      if (busDrag?.lineId === g.marriage.id) {
        const wanted = Math.max(busDrag.barStartY + busDrag.dy, yHi + SHAPE_HALF + 4);
        manual = wanted - busDrag.busY0;
      }
      const route = computeMarriageRoute(g.a, g.b, others, { trunkOffset: manual, maxBusY });
      busBaseById.set(g.marriage.id, marriageBusBase(g.a, g.b, others, { maxBusY }));
      if (route.kind === 'u' && manual === 0) {
        let guard = 0;
        while (
          guard++ < 8 &&
          (maxBusY === undefined || route.busY + GRID_SIZE / 4 <= maxBusY) &&
          placedBuses.some(
            (b) => Math.min(b.x2, route.rightX) - Math.max(b.x1, route.leftX) >= 8 && Math.abs(b.y - route.busY) < 12,
          )
        ) {
          route.busY += GRID_SIZE / 4;
        }
      }
      if (route.kind === 'u') placedBuses.push({ x1: route.leftX, x2: route.rightX, y: route.busY });
      marriageRoutes.set(g.marriage.id, route);
    }
  }
  // 把手拖曳:讀的是這次 render 算出來的走法(barStartY = 目前畫的高度,busY0 = 無偏移時的高度)
  const onBusHandleDown = (e: React.PointerEvent, lineId: string) => {
    const pointerId = e.pointerId;
    const startY = e.clientY;
    const c0 = useGenogramStore.getState().currentCase;
    const line = c0?.lines.find((l) => l.id === lineId);
    const a = c0?.persons.find((p) => p.id === line?.fromPersonId);
    const b = c0?.persons.find((p) => p.id === line?.toPersonId);
    if (!c0 || !line || !a || !b) return;
    // 目前畫出來的橫桿高度(直線 = 兩人中線),以及「無偏移」時路線會落在哪(當作偏移量的基準)
    const shown = marriageRoutes.get(lineId);
    const barStartY = shown && shown.kind === 'u' ? shown.busY : (a.position.y + b.position.y) / 2;
    const busY0 = busBaseById.get(lineId) ?? Math.max(a.position.y, b.position.y) + SHAPE_HALF + GRID_SIZE / 4;
    setBusDrag({ lineId, dy: 0, barStartY, busY0 });
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      setBusDrag({ lineId, dy: (ev.clientY - startY) / viewZoom, barStartY, busY0 });
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      setBusDrag(null);
      const dy = (ev.clientY - startY) / viewZoom;
      const yHi = Math.max(a.position.y, b.position.y);
      const wanted = Math.max(barStartY + dy, yHi + SHAPE_HALF + 4);
      const step = GRID_SIZE / 4;
      const offset = Math.round((wanted - busY0) / step) * step;
      const latest = useGenogramStore.getState().currentCase?.lines.find((l) => l.id === lineId);
      if (!latest) return;
      if ((latest.visual.trunkOffset ?? 0) === offset) return;
      // 偏移回到 0 = 交回自動(拿掉欄位)
      const visual = { ...latest.visual, trunkOffset: offset === 0 ? undefined : offset };
      updateLine(lineId, { visual });
    };
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
  };
  // 雙擊把手:拿掉手動高度,回到自動(1.5.1;一步可復原)
  const onBusHandleReset = (lineId: string) => {
    const line = useGenogramStore.getState().currentCase?.lines.find((l) => l.id === lineId);
    if (!line || line.visual.trunkOffset === undefined) return;
    const visual = { ...line.visual };
    delete visual.trunkOffset;
    updateLine(lineId, { visual });
  };
  // 人 vs 線(不允許壓到自己非端點的線):婚姻線若是 U 型,用橫桿那一段判;其餘用兩端直線
  {
    const ps = currentCase.persons;
    const busOf = new Map<string, MarriageRoute>();
    for (const g of marriageGroups) {
      const r = marriageRoutes.get(g.marriage.id);
      if (r) busOf.set(g.marriage.id, r);
    }
    for (const p of ps) {
      if (collidingPersonIds.has(p.id)) continue;
      for (const l of currentCase.lines) {
        const r = busOf.get(l.id);
        if (r && r.kind === 'u') {
          if (l.fromPersonId === p.id || l.toPersonId === p.id) continue;
          if (bandHitsZone(r.leftX, r.rightX, r.busY - 2, r.busY + 2, personZone(p))) {
            collidingPersonIds.add(p.id);
            break;
          }
          continue;
        }
        if (personHitsLine(p, l, ps)) {
          collidingPersonIds.add(p.id);
          break;
        }
      }
    }
  }
  const routeBaseline = (id: string) => {
    const r = marriageRoutes.get(id);
    return r && r.kind === 'u' ? r.busY : undefined;
  };
  // 婚姻 fork 重疊處理(重疊修正):
  //   1. 自動錯層 — 兩段婚姻的子女橫桿 x 重疊且高度相同時,後者往下錯半格,
  //      同一邊畫多段關係也能各自成層看得清。只調「顯示層」橫桿高度,不動使用者的人物位置。
  //   2. 錯不開(空間被子女頂住)才標紅色警示,交回使用者調整。
  const marriageTrunkYOverrides = new Map<string, number>();
  const collidingMarriageIds = new Set<string>();
  {
    const OVERLAP_MIN = 8; // 橫桿 x 範圍至少疊到 8px 才算同一區
    const SAME_LEVEL = 12; // 高度差 < 12px 視為同一層(需要錯開)
    const STEP = GRID_SIZE / 2; // 每層錯開半格(40px)
    const forks = marriageGroups
      .map((g) => ({
        id: g.marriage.id,
        geo: computeForkGeometry(g.a, g.b, g.childBundles, routeBaseline(g.marriage.id)),
      }))
      .filter((f) => f.geo.hasChildren)
      // 排序讓結果穩定:左邊的先佔基準層,右邊的往下錯
      .sort((a, b) => a.geo.midX - b.geo.midX || a.id.localeCompare(b.id));
    const placed: { id: string; geo: (typeof forks)[number]['geo']; y: number }[] =
      [];
    for (const f of forks) {
      let y = f.geo.trunkY;
      const maxY = f.geo.minChildTop - SAME_LEVEL; // 下限:別壓到自己的子女頂邊
      const conflict = () =>
        placed.some((p) => {
          const xOverlap =
            Math.min(f.geo.hbarMaxX, p.geo.hbarMaxX) -
            Math.max(f.geo.hbarMinX, p.geo.hbarMinX);
          return xOverlap >= OVERLAP_MIN && Math.abs(y - p.y) < SAME_LEVEL;
        });
      let guard = 0;
      while (conflict() && y + STEP <= maxY && guard < 8) {
        y += STEP;
        guard++;
      }
      if (conflict()) {
        // 錯到底仍同層(子女空間不夠)→ 紅色警示,交回使用者
        collidingMarriageIds.add(f.id);
        placed
          .filter((p) => {
            const xOverlap =
              Math.min(f.geo.hbarMaxX, p.geo.hbarMaxX) -
              Math.max(f.geo.hbarMinX, p.geo.hbarMinX);
            return xOverlap >= OVERLAP_MIN && Math.abs(y - p.y) < SAME_LEVEL;
          })
          .forEach((p) => collidingMarriageIds.add(p.id));
      }
      if (y !== f.geo.trunkY) marriageTrunkYOverrides.set(f.id, y);
      placed.push({ id: f.id, geo: f.geo, y });
    }
  }
  // 交叉跳線(1.5.0):每段婚姻實際畫出來的結構線段(婚姻線 / U 型兩端 / 主幹 / 橫桿 / 子女直線),
  // 給別段婚姻找交點用;交叉處由 MarriageGroup 鼓小弧。只算交點,不改任何走法。
  const marriageSegmentsById = new Map<string, Seg[]>();
  for (const g of marriageGroups) {
    const route = marriageRoutes.get(g.marriage.id);
    const geo = computeForkGeometry(g.a, g.b, g.childBundles, routeBaseline(g.marriage.id));
    const trunkY = marriageTrunkYOverrides.get(g.marriage.id) ?? geo.trunkY;
    const [L, R] = g.a.position.x <= g.b.position.x ? [g.a, g.b] : [g.b, g.a];
    const out: Seg[] = [];
    if (route && route.kind === 'u') {
      out.push({ x1: L.position.x, y1: L.position.y - topEdgeY(L.shape), x2: L.position.x, y2: route.busY });
      out.push({ x1: L.position.x, y1: route.busY, x2: R.position.x, y2: route.busY });
      out.push({ x1: R.position.x, y1: R.position.y - topEdgeY(R.shape), x2: R.position.x, y2: route.busY });
    } else {
      out.push({ x1: L.position.x, y1: L.position.y, x2: R.position.x, y2: R.position.y });
    }
    if (geo.hasChildren) {
      const top = route && route.kind === 'u' ? route.busY : geo.midY;
      out.push({ x1: geo.midX, y1: top, x2: geo.midX, y2: trunkY });
      if (geo.needHbar) out.push({ x1: geo.hbarMinX, y1: trunkY, x2: geo.hbarMaxX, y2: trunkY });
      for (const cb of geo.sortedChildren) {
        const ax = geo.childAnchorX.get(cb.child.id) ?? cb.child.position.x;
        out.push({ x1: ax, y1: trunkY, x2: ax, y2: cb.child.position.y + topEdgeY(cb.child.shape) });
      }
    }
    marriageSegmentsById.set(g.marriage.id, out);
  }
  const crossingSegmentsFor = (id: string): Seg[] => {
    const acc: Seg[] = [];
    for (const [k, v] of marriageSegmentsById) if (k !== id) acc.push(...v);
    return acc;
  };

  // ==================== Helpers ====================
  // 先把 screen 座標轉到 SVG root(未變形);再反推 <g transform> 的 pan/zoom
  const toSvgPoint = (clientX: number, clientY: number) => {
    if (!svgRef.current) return { x: 0, y: 0 };
    const pt = svgRef.current.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const ctm = svgRef.current.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    const root = pt.matrixTransform(ctm.inverse());
    return {
      x: (root.x - viewPan.x) / viewZoom,
      y: (root.y - viewPan.y) / viewZoom,
    };
  };

  const hasParents = (personId: string) =>
    currentCase.lines.some(
      (l) => l.toPersonId === personId && STANDARD_PARENT_CHILD_SUBTYPES.has(l.subType),
    );

  const countSpousesOnSide = (personId: string, dir: 'left' | 'right') => {
    const person = currentCase.persons.find((p) => p.id === personId);
    if (!person) return 0;
    return currentCase.lines.filter((l) => {
      if (!MARRIAGE_SUBTYPES.has(l.subType)) return false;
      if (l.fromPersonId !== personId && l.toPersonId !== personId) {
        return false;
      }
      const otherId =
        l.fromPersonId === personId ? l.toPersonId : l.fromPersonId;
      const other = currentCase.persons.find((p) => p.id === otherId);
      if (!other) return false;
      const dx = other.position.x - person.position.x;
      return dir === 'right' ? dx > 0 : dx < 0;
    }).length;
  };

  // 有 outgoing placed-out/fostered/sperm-donor 線 → 出養/寄養父母 / 捐精者,應縮小顯示
  const hasOutgoingPlacedOutOrFostered = (personId: string) =>
    currentCase.lines.some(
      (l) => l.fromPersonId === personId && SECONDARY_PARENT_SUBTYPES.has(l.subType),
    );

  // Connector 釋放點命中:依序測 person → unit body → ecosystem polygon
  const hitConnectorTarget = (
    x: number,
    y: number,
    sourceUnitId: string,
  ): ConnectorTarget | null => {
    const person = findPersonAt(x, y);
    if (person) return { type: 'person', id: person.id };
    const units = currentCase.networkUnits ?? [];
    const unit = units.find((u) => {
      if (u.id === sourceUnitId) return false;
      return (
        Math.abs(u.position.x - x) <= UNIT_HALF_W &&
        Math.abs(u.position.y - y) <= UNIT_HALF_H
      );
    });
    if (unit) return { type: 'unit', id: unit.id };
    const ecos = currentCase.ecosystems ?? [];
    const eco = ecos.find((e) => pointInPolygon(x, y, e.points));
    if (eco) return { type: 'ecosystem', id: eco.id };
    return null;
  };

  const findPersonAt = (x: number, y: number): Person | null => {
    for (const p of currentCase.persons) {
      const dx = Math.abs(p.position.x - x);
      const dy = Math.abs(p.position.y - y);
      const limit = p.shape === 'institution' ? UNIT_HALF_W : SHAPE_HALF;
      if (dx <= limit && dy <= SHAPE_HALF) return p;
    }
    return null;
  };

  const findMarriageAt = (
    x: number,
    y: number,
    threshold = 15,
  ): LineType | null => {
    for (const m of marriageLines) {
      const a = currentCase.persons.find((p) => p.id === m.fromPersonId);
      const b = currentCase.persons.find((p) => p.id === m.toPersonId);
      if (!a || !b) continue;
      const r = marriageRoutes.get(m.id);
      let d: number;
      if (r && r.kind === 'u') {
        // U 型:兩條垂直段 + 橫桿,取最近的
        const [L, R] = a.position.x <= b.position.x ? [a, b] : [b, a];
        d = Math.min(
          distToSegment(x, y, L.position.x, L.position.y, L.position.x, r.busY),
          distToSegment(x, y, L.position.x, r.busY, R.position.x, r.busY),
          distToSegment(x, y, R.position.x, R.position.y, R.position.x, r.busY),
        );
      } else {
        d = distToSegment(x, y, a.position.x, a.position.y, b.position.x, b.position.y);
      }
      if (d <= threshold) return m;
    }
    return null;
  };

  // 決定拖動端:bio 線固定 from,其他依距離
  const decideEnd = (
    line: LineType,
    from: Person,
    to: Person,
    clickX: number,
    clickY: number,
  ): 'from' | 'to' => {
    if (BIO_SUBTYPES.has(line.subType)) return 'from';
    const dFrom = Math.hypot(clickX - from.position.x, clickY - from.position.y);
    const dTo = Math.hypot(clickX - to.position.x, clickY - to.position.y);
    return dFrom < dTo ? 'from' : 'to';
  };

  // ==================== Line 直接拖 (document-level) ====================
  const onLinePointerDown = (e: React.PointerEvent, lineId: string) => {
    if (drawMode) return;
    // 點線 = 切換到「編輯既有線」模式,把 pending(待創建新線)取消掉
    // 否則上方藍色 banner 還會在,使用者以為按鈕沒效果
    if (pendingRelation) setPendingRelation(null);
    e.stopPropagation();
    const startLocal = toSvgPoint(e.clientX, e.clientY);

    // 判斷這次要拖哪些 lines
    // 如果 line 已被選中且 selectedLineIds.length > 1 → 多條一起拖
    // 否則 → 只拖這條
    const isInMultiSelect =
      selectedLineIds.includes(lineId) && selectedLineIds.length > 1;
    const lineIdsToDrag = isInMultiSelect ? selectedLineIds : [lineId];

    const drags: LineDragEntry[] = [];
    for (const lid of lineIdsToDrag) {
      const ln = currentCase.lines.find((l) => l.id === lid);
      if (!ln) continue;
      const f = currentCase.persons.find((p) => p.id === ln.fromPersonId);
      const t = currentCase.persons.find((p) => p.id === ln.toPersonId);
      if (!f || !t) continue;
      drags.push({
        lineId: lid,
        end: decideEnd(ln, f, t, startLocal.x, startLocal.y),
      });
    }
    if (drags.length === 0) return;

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const pointerId = e.pointerId;
    let dragging = false;

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const dx = ev.clientX - startClientX;
      const dy = ev.clientY - startClientY;
      if (!dragging && Math.abs(dx) + Math.abs(dy) > DRAG_THRESHOLD) {
        dragging = true;
      }
      if (dragging) {
        const local = toSvgPoint(ev.clientX, ev.clientY);
        setHandleDrag({
          drags,
          currentX: local.x,
          currentY: local.y,
          pointerId,
        });
      }
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      if (dragging) {
        const local = toSvgPoint(ev.clientX, ev.clientY);
        const personTarget = findPersonAt(local.x, local.y);
        if (personTarget) {
          // 智慧分派:bio 的 from 端丟在另一人身上
          //  - 該人已婚 → 視為丟在其婚姻線 → 加 A→M1, A→M2 為 placed-out(次要父母,虛線縮人)
          //  - 該人未婚 → 加 A→Z 為 placed-out(單一次要父母,虛線縮人)
          //  - 原本的 X+Y 親生父母線「不動」(修原本會斷掉變捐精的 bug)
          for (const d of drags) {
            const ln = currentCase.lines.find((l) => l.id === d.lineId);
            if (!ln) continue;
            // Guard A:丟回自己原本那端 → 取消(no-op)
            const currentEnd =
              d.end === 'from' ? ln.fromPersonId : ln.toPersonId;
            if (personTarget.id === currentEnd) continue;
            if (BIO_SUBTYPES.has(ln.subType) && d.end === 'from') {
              const childId = ln.toPersonId;
              // Guard B:不能讓自己變自己的父母
              if (personTarget.id === childId) continue;
              const targetMarriage = marriageLines.find(
                (mm) =>
                  mm.fromPersonId === personTarget.id ||
                  mm.toPersonId === personTarget.id,
              );
              // Guard C:目標婚姻已包含原父母(丟回自家婚姻) → 取消
              const isOwnMarriage =
                !!targetMarriage &&
                (targetMarriage.fromPersonId === ln.fromPersonId ||
                  targetMarriage.toPersonId === ln.fromPersonId);
              if (isOwnMarriage) continue;
              if (
                targetMarriage &&
                targetMarriage.id !== ln.id
              ) {
                addSecondaryParentsFromMarriage(childId, targetMarriage.id);
                continue;
              }
              // 未婚的人 → 單一次要父母
              addSecondaryParentFromPerson(childId, personTarget.id);
              continue;
            }
            updateLineEndpoint(d.lineId, d.end, personTarget.id);
          }
        } else {
          const marriageTarget = findMarriageAt(local.x, local.y);
          if (marriageTarget) {
            for (const d of drags) {
              const ln = currentCase.lines.find((l) => l.id === d.lineId);
              if (
                ln &&
                BIO_SUBTYPES.has(ln.subType) &&
                d.end === 'from' &&
                ln.id !== marriageTarget.id
              ) {
                addSecondaryParentsFromMarriage(ln.toPersonId, marriageTarget.id);
              }
            }
          }
        }
      } else {
        // 短按 = 選取
        if (ev.shiftKey) {
          useGenogramStore.getState().toggleLineSelection(lineId);
        } else {
          selectLine(lineId);
        }
      }
      setHandleDrag(null);
    };

    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
  };

  // ==================== Person Drag ====================
  const onPersonPointerDown = (e: React.PointerEvent, personId: string) => {
    if (drawMode) return;
    // 關係線 pending mode:點到第二個人 → 建立關係線
    if (pendingRelation) {
      e.stopPropagation();
      const sourceId =
        inspectorTarget?.type === 'person' ? inspectorTarget.id : null;
      if (sourceId && sourceId !== personId) {
        createRelationLine(sourceId, personId, pendingRelation);
      } else {
        setPendingRelation(null);
      }
      return;
    }
    // v1.1: 婚姻線 pending mode:點到第二個人 → 建立婚姻線
    if (pendingMember) {
      e.stopPropagation();
      const sourceId =
        inspectorTarget?.type === 'person' ? inspectorTarget.id : null;
      if (sourceId && sourceId !== personId) {
        createMarriageLine(sourceId, personId, pendingMember);
      } else {
        setPendingMember(null);
      }
      return;
    }
    e.stopPropagation();
    const local = toSvgPoint(e.clientX, e.clientY);

    let ids: string[];
    if (e.shiftKey) {
      togglePersonSelection(personId);
      ids = selectedPersonIds.includes(personId)
        ? selectedPersonIds.filter((x) => x !== personId)
        : [...selectedPersonIds, personId];
    } else if (selectedPersonIds.includes(personId)) {
      ids = selectedPersonIds;
    } else {
      selectPerson(personId);
      ids = [personId];
    }

    const origPositions = ids
      .map((id) => currentCase.persons.find((p) => p.id === id))
      .filter((p): p is Person => !!p)
      .map((p) => ({ id: p.id, x: p.position.x, y: p.position.y }));

    // 若拖動的是選取群組內的人 → 同時帶著選取的單位一起移
    const isInGroup = selectedPersonIds.includes(personId);
    const unitsToDrag = isInGroup ? selectedUnitIds : [];
    const origUnitPositions = unitsToDrag
      .map((id) => (currentCase.networkUnits ?? []).find((u) => u.id === id))
      .filter((u): u is NetworkUnit => !!u)
      .map((u) => ({ id: u.id, x: u.position.x, y: u.position.y }));

    // 快照拖曳前狀態 — pointerup 時補記復原(#123)
    dragStartCaseRef.current = useGenogramStore.getState().currentCase;
    dragRef.current = {
      mode: 'person',
      personIds: origPositions.map((o) => o.id),
      startX: local.x,
      startY: local.y,
      origPositions,
      origUnitPositions,
      carried: circlesToCarry(
        currentCase,
        origPositions.map((o) => o.id),
        origUnitPositions.map((o) => o.id),
      ),
      pointerId: e.pointerId,
      moved: false,
    };
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  };

  // ==================== Person ▲ 拖出「未明家人」線 ====================
  /** 四個箭頭的長按拖曳(1.5.0):幽靈線跟著指標,放手時用 services/arrowDrop 決定做什麼 */
  const onArrowDragStart = (e: React.PointerEvent, personId: string, dir: ArrowDir) => {
    e.stopPropagation();
    if (drawMode) return;
    const fromPerson = currentCase.persons.find((p) => p.id === personId);
    if (!fromPerson) return;
    const pointerId = e.pointerId;
    setUnknownFamilyDrag({
      fromPersonId: personId,
      fromX: fromPerson.position.x,
      fromY: fromPerson.position.y,
      x: fromPerson.position.x,
      y: fromPerson.position.y,
    });
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const local = toSvgPoint(ev.clientX, ev.clientY);
      setUnknownFamilyDrag((prev) => (prev ? { ...prev, x: local.x, y: local.y } : null));
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      setUnknownFamilyDrag(null);
      const local = toSvgPoint(ev.clientX, ev.clientY);
      const targetPerson = findPersonAt(local.x, local.y);
      const target = targetPerson
        ? ({ type: 'person', id: targetPerson.id } as const)
        : (() => {
            const m = findMarriageAt(local.x, local.y);
            return m ? ({ type: 'marriage', id: m.id } as const) : null;
          })();
      const latest = useGenogramStore.getState().currentCase;
      if (!latest) return;
      const action = resolveArrowDrop(latest, dir, personId, target);
      if (action.kind === 'marry') createMarriageLine(action.a, action.b, 'marriage');
      else if (action.kind === 'parents') attachParents(action.childId, action.parentIds, action.primary);
      // none:放在空白處或不合理的目標 → 什麼都不建
    };
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
  };
  // ==================== Background (marquee / pan / 畫筆) ====================
  const onBackgroundPointerDown = (e: React.PointerEvent) => {
    // 點背景 → 退出生態圈編輯
    if (editingEcosystemId) setEditingEcosystem(null);
    if (editingHouseholdId) setEditingHousehold(null);
    // 點背景 → 取消關係線 / 婚姻線 pending
    if (pendingRelation) setPendingRelation(null);
    if (pendingMember) setPendingMember(null);
    // 畫筆模式優先
    if (drawMode && e.button === 0) {
      e.preventDefault();
      e.stopPropagation();
      const local = toSvgPoint(e.clientX, e.clientY);
      drawPointerIdRef.current = e.pointerId;
      drawPathRef.current = [local];
      setDrawPath([local]);
      (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      return;
    }
    // 中鍵 or (左鍵 + Space) = 拖移畫布
    const isPan =
      e.button === 1 || (e.button === 0 && spaceHeld);
    const isMarquee = e.button === 0 && !spaceHeld;
    if (!isPan && !isMarquee) return;
    e.preventDefault();
    e.stopPropagation();

    if (isPan) {
      setPanningUI(true);
      dragRef.current = {
        mode: 'pan',
        startClientX: e.clientX,
        startClientY: e.clientY,
        startPanX: viewPan.x,
        startPanY: viewPan.y,
        pointerId: e.pointerId,
      };
      (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      return;
    }

    const local = toSvgPoint(e.clientX, e.clientY);
    dragRef.current = {
      mode: 'marquee',
      startX: local.x,
      startY: local.y,
      currentX: local.x,
      currentY: local.y,
      pointerId: e.pointerId,
    };
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    // 畫筆模式:跟著手走(不吸附),放開後才整理成直角圈
    if (drawMode && drawPointerIdRef.current === e.pointerId) {
      const local = toSvgPoint(e.clientX, e.clientY);
      const next = appendStrokePoint(drawPathRef.current, local, 4 / viewZoom);
      if (next !== drawPathRef.current) {
        drawPathRef.current = next;
        setDrawPath(next);
      }
      return;
    }

    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;

    if (d.mode === 'pan') {
      const dx = e.clientX - d.startClientX;
      const dy = e.clientY - d.startClientY;
      setViewPan(d.startPanX + dx, d.startPanY + dy);
      return;
    }

    const local = toSvgPoint(e.clientX, e.clientY);

    if (d.mode === 'person') {
      const dx = local.x - d.startX;
      const dy = local.y - d.startY;
      if (!d.moved && Math.abs(dx) + Math.abs(dy) > DRAG_THRESHOLD) d.moved = true;
      if (d.moved) {
        d.origPositions.forEach((op) => {
          movePerson(op.id, op.x + dx, op.y + dy);
        });
        d.origUnitPositions.forEach((op) => {
          moveNetworkUnit(op.id, op.x + dx, op.y + dy);
        });
        placeCarriedCircles(d.carried, dx, dy);
      }
    } else if (d.mode === 'marquee') {
      d.currentX = local.x;
      d.currentY = local.y;
      setMarquee({
        x: Math.min(d.startX, d.currentX),
        y: Math.min(d.startY, d.currentY),
        w: Math.abs(d.currentX - d.startX),
        h: Math.abs(d.currentY - d.startY),
      });
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    // 畫筆模式:頭尾夠近 → 整理成直角圈(吸附格線),外觀跟同住圈一樣是圓角
    if (drawMode && drawPointerIdRef.current === e.pointerId) {
      drawPointerIdRef.current = null;
      const path = drawPathRef.current;
      drawPathRef.current = [];
      setDrawPath([]);
      if (isClosedStroke(path, GRID_SIZE)) {
        const zone = strokeToZone(path, GRID_SIZE);
        if (zone.length >= 3) {
          addEcosystem(zone);
          setDrawMode(false);
        }
      }
      return;
    }

    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;

    if (d.mode === 'person') {
      if (d.moved) {
        // Step 1: snap 人跟單位到 grid
        d.origPositions.forEach((op) => {
          const p = currentCase.persons.find((x) => x.id === op.id);
          if (p) {
            movePerson(
              op.id,
              snapToGrid(p.position.x),
              snapToGrid(p.position.y),
            );
          }
        });
        d.origUnitPositions.forEach((op) => {
          const u = (currentCase.networkUnits ?? []).find(
            (x) => x.id === op.id,
          );
          if (u) {
            moveNetworkUnit(
              op.id,
              snapToGrid(u.position.x),
              snapToGrid(u.position.y),
            );
          }
        });
        // 圈跟著套用 snap 後的實際位移量
        placeCarriedCircles(
          d.carried,
          ...appliedOffset(
            useGenogramStore.getState().currentCase,
            d.origPositions,
            d.origUnitPositions,
          ),
        );
        // Step 2: 若任何被拖的人重疊別人或壓到線 → 整組回原位
        const movedIds = d.origPositions.map((o) => o.id);
        const movedUnitIds = d.origUnitPositions.map((o) => o.id);
        const latest = useGenogramStore.getState().currentCase;
        if (latest) {
          const anyCollision = movedIds.some((id) => {
            const p = latest.persons.find((x) => x.id === id);
            if (!p) return false;
            const hitPerson = latest.persons.some(
              (q) =>
                q.id !== p.id &&
                !movedIds.includes(q.id) &&
                Math.abs(q.position.x - p.position.x) < COLLISION_TOLERANCE &&
                Math.abs(q.position.y - p.position.y) < COLLISION_TOLERANCE,
            );
            if (hitPerson) return true;
            return latest.lines.some((l) =>
              personHitsLine(p, l, latest.persons),
            );
          });
          // 單位 vs 非同組單位重疊也算
          const unitOverlap = movedUnitIds.some((id) => {
            const u = latest.networkUnits?.find((x) => x.id === id);
            if (!u) return false;
            return (latest.networkUnits ?? []).some(
              (o) =>
                !movedUnitIds.includes(o.id) &&
                Math.abs(o.position.x - u.position.x) < 80 &&
                Math.abs(o.position.y - u.position.y) < 40,
            );
          });
          if (anyCollision || unitOverlap) {
            d.origPositions.forEach((op) => {
              movePerson(op.id, op.x, op.y);
            });
            d.origUnitPositions.forEach((op) => {
              moveNetworkUnit(op.id, op.x, op.y);
            });
            placeCarriedCircles(d.carried, 0, 0);
          }
        }
        // 一個拖曳手勢 = 一格復原(#123):用「按下時快照」補記 history。
        // 位置最終沒變(被碰撞整組退回)就不記,避免占用復原格。
        const before = dragStartCaseRef.current;
        const after = useGenogramStore.getState().currentCase;
        if (before && after && before !== after) {
          const posChanged =
            d.origPositions.some((op) => {
              const a = before.persons.find((p) => p.id === op.id)?.position;
              const b = after.persons.find((p) => p.id === op.id)?.position;
              return !!a && !!b && (a.x !== b.x || a.y !== b.y);
            }) ||
            d.origUnitPositions.some((op) => {
              const a = before.networkUnits?.find((u) => u.id === op.id)
                ?.position;
              const b = after.networkUnits?.find((u) => u.id === op.id)
                ?.position;
              return !!a && !!b && (a.x !== b.x || a.y !== b.y);
            });
          if (posChanged) commitMoveHistory(before);
        }
      }
      dragStartCaseRef.current = null;
    } else if (d.mode === 'marquee') {
      const rect = {
        x1: Math.min(d.startX, d.currentX),
        y1: Math.min(d.startY, d.currentY),
        x2: Math.max(d.startX, d.currentX),
        y2: Math.max(d.startY, d.currentY),
      };
      const isRect =
        rect.x2 - rect.x1 > DRAG_THRESHOLD ||
        rect.y2 - rect.y1 > DRAG_THRESHOLD;
      if (isRect) {
        const personIds = currentCase.persons
          .filter(
            (p) =>
              p.position.x >= rect.x1 &&
              p.position.x <= rect.x2 &&
              p.position.y >= rect.y1 &&
              p.position.y <= rect.y2,
          )
          .map((p) => p.id);

        // 線條:兩端都在 rect 內才算被框到
        const lineIds = currentCase.lines
          .filter((l) => {
            const f = currentCase.persons.find((p) => p.id === l.fromPersonId);
            const t = currentCase.persons.find((p) => p.id === l.toPersonId);
            if (!f || !t) return false;
            const fIn =
              f.position.x >= rect.x1 &&
              f.position.x <= rect.x2 &&
              f.position.y >= rect.y1 &&
              f.position.y <= rect.y2;
            const tIn =
              t.position.x >= rect.x1 &&
              t.position.x <= rect.x2 &&
              t.position.y >= rect.y1 &&
              t.position.y <= rect.y2;
            return fIn && tIn;
          })
          .map((l) => l.id);

        // 網絡單位:單位盒跟 rect 有重疊就算被框到(尺寸見 unitBox.ts)
        const unitIds = (currentCase.networkUnits ?? [])
          .filter((u) => {
            if (!u.isActive) return false;
            const ux1 = u.position.x - UNIT_HALF_W;
            const ux2 = u.position.x + UNIT_HALF_W;
            const uy1 = u.position.y - UNIT_HALF_H;
            const uy2 = u.position.y + UNIT_HALF_H;
            return (
              rect.x1 < ux2 &&
              rect.x2 > ux1 &&
              rect.y1 < uy2 &&
              rect.y2 > uy1
            );
          })
          .map((u) => u.id);

        // 允許人+單位同時被選中(可以一起拖);線只在獨自被框時選取
        if (personIds.length > 0 && unitIds.length > 0) {
          selectPersonsAndUnits(personIds, unitIds);
        } else if (personIds.length > 0) {
          selectPersons(personIds);
          setSelectedConnector(null);
        } else if (unitIds.length > 0) {
          selectUnits(unitIds);
          setSelectedConnector(null);
        } else if (lineIds.length > 0) {
          selectLines(lineIds);
          setSelectedConnector(null);
        } else {
          clearSelection();
          setSelectedConnector(null);
        }
      } else {
        clearSelection();
        setSelectedConnector(null);
      }
      setMarquee(null);
    } else if (d.mode === 'pan') {
      setPanningUI(false);
    }
    dragRef.current = null;
  };

  // 游標樣式:畫筆模式 → crosshair / 按住 Space → grab / 拖 pan 中 → grabbing
  const panning = panningUI;
  const cursor = drawMode
    ? 'crosshair'
    : panning
      ? 'grabbing'
      : spaceHeld
        ? 'grab'
        : 'default';

  return (
    <>
    <svg
      ref={svgRef}
      id="canvas-svg"
      data-render="gn-rl-1"
      data-edge="28"
      width="100%"
      height="100%"
      style={{
        display: 'block',
        touchAction: 'none',
        WebkitTouchCallout: 'none',
        width: '100%',
        height: '100%',
        cursor,
      }}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerDown={() => {
        // 點畫布 → 把 input/textarea 的 focus 移除,
        // 這樣全域 Delete 鍵才能刪掉畫布的選取項(不會被當成輸入框輸入)
        const active = document.activeElement as HTMLElement | null;
        if (
          active &&
          (active.tagName === 'INPUT' ||
            active.tagName === 'TEXTAREA' ||
            active.isContentEditable)
        ) {
          active.blur();
        }
      }}
    >
      <defs>
        <pattern
          id="dotGrid"
          width={GRID_SIZE}
          height={GRID_SIZE}
          patternUnits="userSpaceOnUse"
        >
          <circle cx={GRID_SIZE / 2} cy={GRID_SIZE / 2} r={1.2} fill="#e5e5e7" />
        </pattern>
      </defs>

      {/* 白色底 + 背景 pointerdown — 不進入 <g transform>,一直覆蓋視窗 */}
      <rect
        width="100%"
        height="100%"
        fill="#ffffff"
        onPointerDown={onBackgroundPointerDown}
      />

      {/* 可變形層:格線 + 所有內容都套用 pan/zoom */}
      <g
        transform={`translate(${viewPan.x} ${viewPan.y}) scale(${viewZoom})`}
      >
        <rect
          x={-10000}
          y={-10000}
          width={20000}
          height={20000}
          fill="url(#dotGrid)"
          onPointerDown={onBackgroundPointerDown}
          style={{ pointerEvents: 'visiblePainted' }}
        />

      {/* 同住成員圈:與生態圈同一套元件與手勢(1.5.0);沒有自訂形狀時自動包住成員 */}
      {(currentCase.households ?? []).map((hh) => (
        <HouseholdPolygon
          key={hh.id}
          household={hh}
          persons={currentCase.persons}
          onStartDrag={(ev, hhId) => {
            if (drawMode) return;
            const orig = hh.points;
            startZoneDrag(
              ev,
              (dx, dy) => moveHousehold(hhId, dx, dy),
              () => commitHouseholdEdit(hhId, orig),
            );
          }}
          onVertexDown={(ev, h, points, vIdx) =>
            startZoneVertexDrag(
              ev,
              points,
              vIdx,
              (pts) => setHouseholdPointsTransient(h.id, pts),
              () => commitHouseholdEdit(h.id, h.points),
            )
          }
          onEdgeDown={(ev, h, points, eIdx) =>
            startZoneEdgeDrag(
              ev,
              points,
              eIdx,
              (pts) => setHouseholdPointsTransient(h.id, pts),
              () => commitHouseholdEdit(h.id, h.points),
            )
          }
        />
      ))}
      {/* 生態圈(多個自訂多邊形) */}
      {(currentCase.ecosystems ?? []).map((eco) => (
        <EcosystemPolygon
          key={eco.id}
          ecosystem={eco}
          onStartDrag={(ev, ecoId) => {
            if (drawMode) return;
            const orig = eco.points;
            startZoneDrag(
              ev,
              (dx, dy) => moveEcosystem(ecoId, dx, dy),
              () => commitEcosystemEdit(ecoId, orig),
            );
          }}
          onVertexDown={(ev, ecoId, vIdx) =>
            startZoneVertexDrag(
              ev,
              eco.points,
              vIdx,
              (pts) => setEcosystemPointsTransient(ecoId, pts),
              () => commitEcosystemEdit(ecoId, eco.points),
            )
          }
          onEdgeDown={(ev, ecoId, edgeIdx) =>
            startZoneEdgeDrag(
              ev,
              eco.points,
              edgeIdx,
              (pts) => setEcosystemPointsTransient(ecoId, pts),
              () => commitEcosystemEdit(ecoId, eco.points),
            )
          }
        />
      ))}
      {/* 畫筆即時預覽 */}
      {drawMode && drawPath.length > 0 && (
        <>
          <path
            d={strokePreviewPath(drawPath)}
            fill="none"
            stroke="#007aff"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ pointerEvents: 'none' }}
          />
          {/* 起點標記 */}
          <circle
            cx={drawPath[0].x}
            cy={drawPath[0].y}
            r={6}
            fill="none"
            stroke="#007aff"
            strokeWidth={1.5}
            style={{ pointerEvents: 'none' }}
          />
        </>
      )}

      {/* 網絡單位(服務中的) */}
      {(currentCase.networkUnits ?? [])
        .filter((u) => u.isActive)
        .map((unit) => (
          <NetworkUnitShape
            key={unit.id}
            unit={unit}
            persons={currentCase.persons}
            units={currentCase.networkUnits ?? []}
            ecosystems={currentCase.ecosystems ?? []}
            selected={selectedUnitIds.includes(unit.id)}
            colliding={!exporting && collidingUnitIds.has(unit.id)}
            draggingConnector={connectorDrag ?? undefined}
            selectedConnectorId={
              selectedConnector?.unitId === unit.id
                ? selectedConnector.connectorId
                : null
            }
            onConnectorDelete={(connectorId) => {
              removeConnector(unit.id, connectorId);
              setSelectedConnector(null);
            }}
            onDelete={() => {
              // 多選狀態下按 X 刪「全部選取的單位」(與鍵盤 Delete 一致)
              if (
                selectedUnitIds.includes(unit.id) &&
                selectedUnitIds.length > 1
              ) {
                removeNetworkUnits(selectedUnitIds);
              } else {
                removeNetworkUnit(unit.id);
              }
            }}
            onTriangleDown={(e, unitId) => {
              if (drawMode) return;
              const local0 = toSvgPoint(e.clientX, e.clientY);
              const pointerId = e.pointerId;
              let dragging = false;
              const startClientX = e.clientX;
              const startClientY = e.clientY;
              setConnectorDrag({
                unitId,
                connectorId: null,
                x: local0.x,
                y: local0.y,
              });
              const onMove = (ev: PointerEvent) => {
                if (ev.pointerId !== pointerId) return;
                const dxp = ev.clientX - startClientX;
                const dyp = ev.clientY - startClientY;
                if (
                  !dragging &&
                  Math.abs(dxp) + Math.abs(dyp) > DRAG_THRESHOLD
                ) {
                  dragging = true;
                }
                if (dragging) {
                  const local = toSvgPoint(ev.clientX, ev.clientY);
                  setConnectorDrag({
                    unitId,
                    connectorId: null,
                    x: local.x,
                    y: local.y,
                  });
                }
              };
              const onUp = (ev: PointerEvent) => {
                if (ev.pointerId !== pointerId) return;
                document.removeEventListener('pointermove', onMove);
                document.removeEventListener('pointerup', onUp);
                document.removeEventListener('pointercancel', onUp);
                setConnectorDrag(null);
                if (!dragging) return; // 沒拖 → 取消(線消失,等同沒按)
                const local = toSvgPoint(ev.clientX, ev.clientY);
                const tgt = hitConnectorTarget(local.x, local.y, unitId);
                if (tgt) addConnector(unitId, tgt);
              };
              document.addEventListener('pointermove', onMove);
              document.addEventListener('pointerup', onUp);
              document.addEventListener('pointercancel', onUp);
            }}
            onConnectorDown={(e, unitId, connectorId) => {
              if (drawMode) return;
              const local0 = toSvgPoint(e.clientX, e.clientY);
              const pointerId = e.pointerId;
              let dragging = false;
              const startClientX = e.clientX;
              const startClientY = e.clientY;
              setConnectorDrag({
                unitId,
                connectorId,
                x: local0.x,
                y: local0.y,
              });
              const onMove = (ev: PointerEvent) => {
                if (ev.pointerId !== pointerId) return;
                const dxp = ev.clientX - startClientX;
                const dyp = ev.clientY - startClientY;
                if (
                  !dragging &&
                  Math.abs(dxp) + Math.abs(dyp) > DRAG_THRESHOLD
                ) {
                  dragging = true;
                }
                if (dragging) {
                  const local = toSvgPoint(ev.clientX, ev.clientY);
                  setConnectorDrag({
                    unitId,
                    connectorId,
                    x: local.x,
                    y: local.y,
                  });
                }
              };
              const onUp = (ev: PointerEvent) => {
                if (ev.pointerId !== pointerId) return;
                document.removeEventListener('pointermove', onMove);
                document.removeEventListener('pointerup', onUp);
                document.removeEventListener('pointercancel', onUp);
                setConnectorDrag(null);
                if (!dragging) {
                  // 短按 = 選中此 connector(顯示 × 刪除按鈕)
                  setSelectedConnector({ unitId, connectorId }); // 互斥由 selectOnly 保證
                  return;
                }
                const local = toSvgPoint(ev.clientX, ev.clientY);
                const tgt = hitConnectorTarget(local.x, local.y, unitId);
                if (tgt) {
                  updateConnectorTarget(unitId, connectorId, tgt);
                } else {
                  // 拖到空白 → 刪除
                  removeConnector(unitId, connectorId);
                }
                setSelectedConnector(null);
              };
              document.addEventListener('pointermove', onMove);
              document.addEventListener('pointerup', onUp);
              document.addEventListener('pointercancel', onUp);
            }}
            onPointerDown={(e) => {
              if (drawMode) return;
              // 關係線 pending mode:點到單位 → 建立 person→unit connector(套 subType)
              // 若該單位已有連到此 person 的 connector → 直接改它的 subType
              if (pendingRelation) {
                e.stopPropagation();
                const sourceId =
                  inspectorTarget?.type === 'person'
                    ? inspectorTarget.id
                    : null;
                if (sourceId) {
                  const existing = findUnitConnectorByPerson(
                    unit.id,
                    sourceId,
                  );
                  if (existing) {
                    setConnectorSubType(
                      unit.id,
                      existing.id,
                      pendingRelation,
                    );
                  } else {
                    addConnector(
                      unit.id,
                      { type: 'person', id: sourceId },
                      pendingRelation,
                    );
                  }
                  setPendingRelation(null);
                } else {
                  setPendingRelation(null);
                }
                return;
              }
              e.stopPropagation();
              // 若此單位已在匡選群組中 → 整組拖(含同時選的人);否則獨拖此單位
              const inGroup = selectedUnitIds.includes(unit.id);
              if (!inGroup) selectUnit(unit.id);
              const unitDragIds = inGroup ? selectedUnitIds : [unit.id];
              const personDragIds = inGroup ? selectedPersonIds : [];
              const origUnitPositions = unitDragIds
                .map((id) =>
                  (currentCase.networkUnits ?? []).find((u) => u.id === id),
                )
                .filter((u): u is NetworkUnit => !!u)
                .map((u) => ({
                  id: u.id,
                  x: u.position.x,
                  y: u.position.y,
                }));
              const origPersonPositions = personDragIds
                .map((id) => currentCase.persons.find((p) => p.id === id))
                .filter((p): p is Person => !!p)
                .map((p) => ({
                  id: p.id,
                  x: p.position.x,
                  y: p.position.y,
                }));
              const carried = circlesToCarry(
                currentCase,
                origPersonPositions.map((o) => o.id),
                origUnitPositions.map((o) => o.id),
              );
              // 拖曳前快照:放手時整次拖曳(含圈)補記一格復原
              const beforeCase = useGenogramStore.getState().currentCase;
              const startClientX = e.clientX;
              const startClientY = e.clientY;
              const pointerId = e.pointerId;
              const onMove = (ev: PointerEvent) => {
                if (ev.pointerId !== pointerId) return;
                const dx = (ev.clientX - startClientX) / viewZoom;
                const dy = (ev.clientY - startClientY) / viewZoom;
                origUnitPositions.forEach((op) => {
                  moveNetworkUnit(op.id, op.x + dx, op.y + dy);
                });
                origPersonPositions.forEach((op) => {
                  movePerson(op.id, op.x + dx, op.y + dy);
                });
                placeCarriedCircles(carried, dx, dy);
              };
              const onUp = (ev: PointerEvent) => {
                if (ev.pointerId !== pointerId) return;
                document.removeEventListener('pointermove', onMove);
                document.removeEventListener('pointerup', onUp);
                document.removeEventListener('pointercancel', onUp);
                // Step 1: snap 到 grid
                const latest = useGenogramStore.getState().currentCase;
                if (!latest) return;
                origUnitPositions.forEach((op) => {
                  const u = (latest.networkUnits ?? []).find(
                    (x) => x.id === op.id,
                  );
                  if (u) {
                    moveNetworkUnit(
                      op.id,
                      snapToGrid(u.position.x),
                      snapToGrid(u.position.y),
                    );
                  }
                });
                origPersonPositions.forEach((op) => {
                  const p = latest.persons.find((x) => x.id === op.id);
                  if (p) {
                    movePerson(
                      op.id,
                      snapToGrid(p.position.x),
                      snapToGrid(p.position.y),
                    );
                  }
                });
                placeCarriedCircles(
                  carried,
                  ...appliedOffset(
                    useGenogramStore.getState().currentCase,
                    origPersonPositions,
                    origUnitPositions,
                  ),
                );
                // Step 2: 碰撞 → 整組回原位(用 raw origPos,與 person drag 一致)
                const latest2 = useGenogramStore.getState().currentCase;
                if (!latest2) return;
                const movedUnitIds = origUnitPositions.map((o) => o.id);
                const movedPersonIds = origPersonPositions.map((o) => o.id);
                const unitOverlap = movedUnitIds.some((id) => {
                  const u = latest2.networkUnits?.find((x) => x.id === id);
                  if (!u) return false;
                  return (latest2.networkUnits ?? []).some(
                    (o) =>
                      !movedUnitIds.includes(o.id) &&
                      Math.abs(o.position.x - u.position.x) < 80 &&
                      Math.abs(o.position.y - u.position.y) < 40,
                  );
                });
                const personOverlap = movedPersonIds.some((id) => {
                  const p = latest2.persons.find((x) => x.id === id);
                  if (!p) return false;
                  const hitPerson = latest2.persons.some(
                    (q) =>
                      q.id !== p.id &&
                      !movedPersonIds.includes(q.id) &&
                      Math.abs(q.position.x - p.position.x) <
                        COLLISION_TOLERANCE &&
                      Math.abs(q.position.y - p.position.y) <
                        COLLISION_TOLERANCE,
                  );
                  if (hitPerson) return true;
                  return latest2.lines.some((l) =>
                    personHitsLine(p, l, latest2.persons),
                  );
                });
                if (unitOverlap || personOverlap) {
                  origUnitPositions.forEach((op) => {
                    moveNetworkUnit(op.id, op.x, op.y);
                  });
                  origPersonPositions.forEach((op) => {
                    movePerson(op.id, op.x, op.y);
                  });
                  placeCarriedCircles(carried, 0, 0);
                }
                // 位置真的變了才記一格復原(被碰撞退回或只是點一下 → 不記)
                const [offX, offY] = appliedOffset(
                  useGenogramStore.getState().currentCase,
                  origPersonPositions,
                  origUnitPositions,
                );
                if (beforeCase && (offX !== 0 || offY !== 0)) {
                  commitMoveHistory(beforeCase);
                }
              };
              document.addEventListener('pointermove', onMove);
              document.addEventListener('pointerup', onUp);
              document.addEventListener('pointercancel', onUp);
            }}
          />
        ))}

      {looseLines.map((line) => {
        const from = currentCase.persons.find((p) => p.id === line.fromPersonId);
        const to = currentCase.persons.find((p) => p.id === line.toPersonId);
        if (!from || !to) return null;
        // 關係線弧形繞過 — 3 種觸發條件(任一成立)
        //   1. 兩端點之間有 member 線 (例:夫妻間的婚姻線)
        //   2. 路徑經過第三人 bbox (例:哥↔嫂線經過弟)
        //   3. 跨過其他 member 線 (例:哥↔嫂線跨過弟↔嫂的婚姻線)
        let arcDetour: 'up' | 'right' | null = null;
        if (line.category === 'relation') {
          // 條件 1:同對 member 線
          const memberBetween = currentCase.lines.find(
            (m) =>
              m.id !== line.id &&
              m.category === 'member' &&
              ((m.fromPersonId === line.fromPersonId &&
                m.toPersonId === line.toPersonId) ||
                (m.fromPersonId === line.toPersonId &&
                  m.toPersonId === line.fromPersonId)),
          );
          // 條件 2:路徑經過第三人 bbox
          // 用 distToSegment(既有 helper)算第三人中心到線段的距離 < SHAPE_HALF + padding
          const PASS_THROUGH_PAD = 6;
          const passesThroughPerson = !memberBetween && currentCase.persons.some((p) => {
            if (p.id === line.fromPersonId || p.id === line.toPersonId) return false;
            const dist = distToSegment(
              p.position.x,
              p.position.y,
              from.position.x,
              from.position.y,
              to.position.x,
              to.position.y,
            );
            return dist < SHAPE_HALF + PASS_THROUGH_PAD;
          });
          // 條件 3:跨過其他 member 線
          // 用 segmentsIntersect(既有 helper,{x,y} 物件參數)
          const crossesMemberLine = !memberBetween && !passesThroughPerson && currentCase.lines.some((m) => {
            if (m.id === line.id) return false;
            if (m.category !== 'member') return false;
            // 跳過共用端點的 member 線(共用端點不算「跨過」)
            if (
              m.fromPersonId === line.fromPersonId ||
              m.fromPersonId === line.toPersonId ||
              m.toPersonId === line.fromPersonId ||
              m.toPersonId === line.toPersonId
            ) return false;
            const mFrom = currentCase.persons.find((p) => p.id === m.fromPersonId);
            const mTo = currentCase.persons.find((p) => p.id === m.toPersonId);
            if (!mFrom || !mTo) return false;
            return segmentsIntersect(
              from.position,
              to.position,
              mFrom.position,
              mTo.position,
            );
          });
          if (memberBetween || passesThroughPerson || crossesMemberLine) {
            const dx = Math.abs(to.position.x - from.position.x);
            const dy = Math.abs(to.position.y - from.position.y);
            // 沿用現行方向選擇:水平線 → 弧形往上;垂直線 → 弧形往右
            arcDetour = dx >= dy ? 'up' : 'right';
          }
        }
        const dragEntry = handleDrag?.drags.find((d) => d.lineId === line.id);
        const override = dragEntry && handleDrag
          ? {
              end: dragEntry.end,
              x: handleDrag.currentX,
              y: handleDrag.currentY,
            }
          : undefined;
        return (
          <Line
            key={line.id}
            line={line}
            from={from}
            to={to}
            selected={selectedLineIds.includes(line.id)}
            dragging={!!dragEntry}
            handleOverride={override}
            onLinePointerDown={(e) => onLinePointerDown(e, line.id)}
            onLineDoubleClick={(e) => {
              // 點兩下原本是 cycleLineSubType,現在改成由 Line 內部開啟編輯備注
              // 父層只負責 stopPropagation
              e.stopPropagation();
            }}
            onDelete={() => {
              // 多選狀態下按 X 刪「全部選取的線」(與鍵盤 Delete 一致)
              if (
                selectedLineIds.includes(line.id) &&
                selectedLineIds.length > 1
              ) {
                removeLines(selectedLineIds);
              } else {
                removeLine(line.id);
              }
            }}
            arcDetour={arcDetour}
          />
        );
      })}

      {/* 出養線:獨立渲染 — 從孩子「頂邊」左/右偏移處,直接到生父母(或婚姻中點) */}
      {placedOutRenders.map((po, idx) => {
        const child = po.child;
        const childX = child.position.x;
        // 判斷生父母在孩子左側還是右側
        const parentOnLeft = po.targetX < childX;
        // 頂邊 y(機構是 -半高 * 0.7,菱形 ~0.85H,其他是 -SHAPE_HALF)
        const topY =
          child.shape === 'institution'
            ? child.position.y - SHAPE_HALF * 0.7
            : child.position.y - SHAPE_HALF;
        // 水平偏移:頂邊上靠父母那側(半寬 70% 處)
        const halfW = child.shape === 'institution' ? UNIT_HALF_W : SHAPE_HALF;
        const hOffset = halfW * 0.6;
        const startX = parentOnLeft ? childX - hOffset : childX + hOffset;
        const startY = topY;
        const firstLineId = po.lineIds[0];
        const selected = po.lineIds.some((id) => selectedLineIds.includes(id));
        const dragging = !!handleDrag?.drags.find((d) =>
          po.lineIds.includes(d.lineId),
        );
        const stroke = dragging
          ? '#ff9500'
          : selected
            ? '#007aff'
            : '#404040';
        const sw = dragging || selected ? 4 : 2.25;
        return (
          <g key={`po-${idx}`}>
            <line
              x1={startX}
              y1={startY}
              x2={po.targetX}
              y2={po.targetY}
              stroke={stroke}
              strokeWidth={sw}
              strokeDasharray="6 4"
            />
            {/* hit area */}
            <line
              x1={startX}
              y1={startY}
              x2={po.targetX}
              y2={po.targetY}
              stroke="transparent"
              strokeWidth={18}
              onPointerDown={(e) => onLinePointerDown(e, firstLineId)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                cycleLineSubType(firstLineId);
              }}
              style={{ cursor: 'grab' }}
            />
          </g>
        );
      })}

      {marriageGroups.map((g) => (
        <MarriageGroup
          key={g.marriage.id}
          marriageLine={g.marriage}
          a={g.a}
          b={g.b}
          childBundles={g.childBundles}
          colliding={!exporting && collidingMarriageIds.has(g.marriage.id)}
          trunkYOverride={marriageTrunkYOverrides.get(g.marriage.id)}
          route={marriageRoutes.get(g.marriage.id)}
          orderBadge={marriageBadges.get(g.marriage.id)}
          onBusHandleDown={onBusHandleDown}
          onBusHandleReset={onBusHandleReset}
          crossingSegments={crossingSegmentsFor(g.marriage.id)}
          selectedLineIds={selectedLineIds}
          handleDrag={handleDrag}
          onLinePointerDown={onLinePointerDown}
          onLineDoubleClick={(e, lineId) => {
            e.stopPropagation();
            cycleLineSubType(lineId);
          }}
          onMarriageDownArrow={() => expandChildFromMarriage(g.marriage.id)}
          onMarriageDownArrowLongPress={() =>
            setTwinDialogTarget({ type: 'marriage', id: g.marriage.id })
          }
          onDeleteLine={(lineId) => {
            // 多選狀態下按 X 刪「全部選取的線」(與鍵盤 Delete 一致)
            if (
              selectedLineIds.includes(lineId) &&
              selectedLineIds.length > 1
            ) {
              removeLines(selectedLineIds);
            } else {
              removeLine(lineId);
            }
          }}
        />
      ))}

      {currentCase.persons.map((person) => {
        const autoShrink = hasOutgoingPlacedOutOrFostered(person.id);
        return (
          <PersonShape
            key={person.id}
            person={person}
            selected={selectedPersonIds.includes(person.id)}
            colliding={!exporting && collidingPersonIds.has(person.id)}
            displayScaleOverride={autoShrink ? 0.7 : undefined}
            onPointerDown={(e) => onPersonPointerDown(e, person.id)}
            onDoubleClick={() => cycleShape(person.id)}
            onDelete={() => {
              // 多選狀態下按 X 刪「全部選取的人物」(與鍵盤 Delete 一致)
              if (
                selectedPersonIds.includes(person.id) &&
                selectedPersonIds.length > 1
              ) {
                removePersons(selectedPersonIds);
              } else {
                removePersons([person.id]);
              }
            }}
          />
        );
      })}

      {/* ▲ 拖曳預覽 — 從來源人物拉一條黑線到游標位置(顏色/粗度跟最終建立的 biological 線一致) */}
      {unknownFamilyDrag && (
        <line
          x1={unknownFamilyDrag.fromX}
          y1={unknownFamilyDrag.fromY}
          x2={unknownFamilyDrag.x}
          y2={unknownFamilyDrag.y}
          stroke="#404040"
          strokeWidth={2.25}
          strokeDasharray="6 4"
          style={{ pointerEvents: 'none' }}
        />
      )}

      {selectedPersonIds.length === 1 &&
        (() => {
          const p = currentCase.persons.find(
            (x) => x.id === selectedPersonIds[0],
          );
          if (!p) return null;
          return (
            <SmallArrows
              person={p}
              hasParents={hasParents(p.id)}
              leftFull={countSpousesOnSide(p.id, 'left') >= 3}
              rightFull={countSpousesOnSide(p.id, 'right') >= 3}
              onDownLongPress={(personId) =>
                setTwinDialogTarget({ type: 'person', id: personId })
              }
              onArrowDrag={(personId, dir, e) => onArrowDragStart(e, personId, dir)}
            />
          );
        })()}

      {marquee && (
        <rect
          x={marquee.x}
          y={marquee.y}
          width={marquee.w}
          height={marquee.h}
          fill="rgba(0,122,255,0.12)"
          stroke="#007aff"
          strokeWidth={1}
          strokeDasharray="4 2"
          style={{ pointerEvents: 'none' }}
        />
      )}
      </g>
    </svg>
    {twinDialogTarget && (
      <TwinDialog
        onConfirm={(count, type) => {
          if (twinDialogTarget.type === 'marriage') {
            expandTwinsFromMarriage(twinDialogTarget.id, count, type);
          } else {
            expandTwinsFromPerson(twinDialogTarget.id, count, type);
          }
          setTwinDialogTarget(null);
        }}
        onCancel={() => setTwinDialogTarget(null)}
      />
    )}
    {/* 關係線 pending 提示 banner — 頂部居中 */}
    {pendingRelation && (() => {
      // RelationSubType (kebab) → labelKey camelCase
      const labelKey = `lineProps.subType.${pendingRelation.replace(
        /-([a-z])/g,
        (_, c) => c.toUpperCase(),
      )}`;
      return (
        <div
          style={{
            position: 'fixed',
            top: 16,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 1000,
            background: '#007aff',
            color: '#fff',
            padding: '8px 16px',
            borderRadius: 6,
            fontSize: 13,
            boxShadow: '0 4px 14px rgba(0,122,255,0.4)',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <span>{t('relation.pendingBanner', { name: t(labelKey) })}</span>
          <button
            onClick={() => setPendingRelation(null)}
            style={{
              background: 'rgba(255,255,255,0.2)',
              border: 'none',
              color: '#fff',
              padding: '2px 8px',
              borderRadius: 4,
              cursor: 'pointer',
              fontSize: 12,
            }}
          >
            ×
          </button>
        </div>
      );
    })()}
    {/* v1.1 婚姻線 pending 提示 banner */}
    {pendingMember && (() => {
      const labelKey = `lineProps.subType.${pendingMember.replace(
        /-([a-z])/g,
        (_, c) => c.toUpperCase(),
      )}`;
      return (
        <div
          style={{
            position: 'fixed',
            top: 16,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 1000,
            background: '#1d1d1f',
            color: '#fff',
            padding: '8px 16px',
            borderRadius: 6,
            fontSize: 13,
            boxShadow: '0 4px 14px rgba(0,0,0,0.4)',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <span>{t('tab2.marriagePending', { name: t(labelKey) })}</span>
          <button
            onClick={() => setPendingMember(null)}
            style={{
              background: 'rgba(255,255,255,0.2)',
              border: 'none',
              color: '#fff',
              padding: '2px 8px',
              borderRadius: 4,
              cursor: 'pointer',
              fontSize: 12,
            }}
          >
            ×
          </button>
        </div>
      );
    })()}
    </>
  );
}
