import { useState } from 'react';
import type {
  BasicShape,
  Line as LineType,
  LineSubType,
  Person,
} from '../../types/genogram';
import {
  getLineStyleKey,
  getDasharray,
  useGenogramStore,
} from '../../store/genogramStore';
import { useT } from '../../i18n';
import DeleteButton from './DeleteButton';
import {
  parallelBezierPath,
  zigzagPathArc,
  wavyPathArcPhase,
  wavyPathStraightPhase,
} from './relationVisual';

// 哪些 RelationSubType 用「自訂幾何」渲染(取代預設 stroke/dasharray)
// v1.1 對齊標準圖:#62 連結=單線, #63 親密=雙線, #64 過度緊密=三線,
//                  #65 靈性=sin+cos 雙波交織, #73 性虐待=鋸齒+上下雙線,
//                  #74 照顧者=單向(>>) 且可翻轉
const RELATION_GEOMETRY_TYPES = new Set<LineSubType>([
  'connected', // 單線(對齊標準圖,不再加雙線)
  'close', // 雙線
  'fused', // 三線
  'spiritual', // sin+cos 雙波交織
  'focus-on', // 單線+箭頭
  'hostile', // 鋸齒
  'close-hostile', // 雙線+鋸齒
  'negative-focus', // 鋸齒+箭頭
  'physical-abuse', // 粗鋸齒+實心箭頭
  'emotional-abuse', // 細鋸齒+空心箭頭
  'sexual-abuse', // 鋸齒+上下平行線+實心箭頭
  'caregiver', // 單向+雙倒角(>>)
  'cutoff', // 中央雙短橫
  'cutoff-repaired', // 中央小圓
]);

// ===== Shape edge clipping(讓線停在形狀邊緣,而非穿過中心)=====
// 跟 PersonShape.tsx 同步
const SHAPE_HALF = 28;
const DIAMOND_HALF = 34 / Math.SQRT2; // ≈ 24.04(對齊 PersonShape 縮小後的菱形 34）
// 機構長條盒的接邊裁切 —— 尺寸來自單一來源,盒子放大時連線端點會自動跟著對
import { UNIT_HALF_H as INST_HALF_H, UNIT_HALF_W as INST_HALF_W } from './unitBox';
const PET_HALF = 16.8;

function getActualShape(p: Person): BasicShape {
  const v = p.genderVariant;
  if (v === 'mtf') return 'circle';
  if (v === 'ftm' || v === 'gay') return 'square';
  if (v === 'lesbian') return 'circle';
  return p.shape;
}

/** 從 person 中心,沿單位向量 (ux,uy) 方向,計算到 shape 邊界的距離 */
function edgeOffset(shape: BasicShape, ux: number, uy: number): number {
  const cosA = Math.abs(ux);
  const sinA = Math.abs(uy);
  const eps = 0.001;
  switch (shape) {
    case 'square':
      return SHAPE_HALF / Math.max(cosA, sinA, eps);
    case 'circle':
    case 'triangle':
      return SHAPE_HALF;
    case 'diamond':
      return DIAMOND_HALF / Math.max(cosA + sinA, eps);
    case 'pet':
      return PET_HALF / Math.max(cosA + sinA, eps);
    case 'institution':
      return Math.min(
        INST_HALF_W / Math.max(cosA, eps),
        INST_HALF_H / Math.max(sinA, eps),
      );
    default:
      return SHAPE_HALF;
  }
}

// 鋸齒 path:從 (x1,y1) 到 (x2,y2),指定振幅 amp 跟波長 wavelen
function zigzagPath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  amp: number,
  wavelen: number,
): string {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len === 0) return '';
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  const segs = Math.max(1, Math.floor(len / wavelen));
  let path = `M ${x1} ${y1}`;
  for (let i = 1; i <= segs; i++) {
    const t = i / segs;
    const cx = x1 + dx * t;
    const cy = y1 + dy * t;
    const offset = (i % 2 === 0 ? 1 : -1) * amp;
    const px = cx + nx * offset;
    const py = cy + ny * offset;
    path += ` L ${px} ${py}`;
  }
  path += ` L ${x2} ${y2}`;
  return path;
}

type HandleOverride = { end: 'from' | 'to'; x: number; y: number };

type Props = {
  line: LineType;
  from: Person;
  to: Person;
  selected: boolean;
  dragging: boolean;
  handleOverride?: HandleOverride;
  onLinePointerDown: (e: React.PointerEvent) => void;
  onLineDoubleClick: (e: React.MouseEvent) => void;
  onDelete?: () => void;
  /** 「弧形繞過」模式 — 同一對人物之間已有 member 線(婚姻/親子),
   *  關係線要避開壓在上面,改用弧形 quadratic bezier 繞過去
   *  'up' = 往上凸(水平 member 用)  'right' = 往右凸(垂直 member 用) */
  arcDetour?: 'up' | 'right' | null;
};

export default function Line({
  line,
  from,
  to,
  selected,
  dragging,
  handleOverride,
  onLinePointerDown,
  onLineDoubleClick,
  onDelete,
  arcDetour,
}: Props) {
  const t = useT();
  const updateLine = useGenogramStore((s) => s.updateLine);
  const [editingNote, setEditingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  // 保密:整條線在畫布上即時消失(跟 Tab1 欄位保密一致的當下回饋)
  // — 不 gate by privacyEnabled,使用者直接從 Tab2「全選保密」勾就生效
  // — 匯出 PNG/JPG 時也是消失(既有 imageExport simplifyLines 邏輯)
  //   必須放在所有 hook 之後才能 early return(React rules of hooks)
  if (line.private) return null;
  const enterEditNote = () => {
    setNoteDraft(line.note ?? '');
    setEditingNote(true);
  };
  const commitNote = () => {
    const trimmed = noteDraft.trim();
    updateLine(line.id, { note: trimmed || undefined });
    setEditingNote(false);
  };
  const cancelNote = () => {
    setEditingNote(false);
    setNoteDraft(line.note ?? '');
  };
  // ===== Shape edge clipping(關係線停在形狀邊緣,而非穿過中心) =====
  // 用兩端 center 之間的方向計算邊距,即使一端被 override 也用 center 方向估
  const sxC = from.position.x;
  const syC = from.position.y;
  const exC = to.position.x;
  const eyC = to.position.y;
  const dxC = exC - sxC;
  const dyC = eyC - syC;
  const lenC = Math.hypot(dxC, dyC) || 1;
  const uxC = dxC / lenC;
  const uyC = dyC / lenC;
  const fromShape = getActualShape(from);
  const toShape = getActualShape(to);
  const fromOfs = edgeOffset(fromShape, uxC, uyC);
  const toOfs = edgeOffset(toShape, -uxC, -uyC);

  // 兩 center 距離太近就不裁切(避免端點交錯)
  const canClip = lenC > fromOfs + toOfs + 4;
  const sxClipped = canClip ? sxC + uxC * fromOfs : sxC;
  const syClipped = canClip ? syC + uyC * fromOfs : syC;
  const exClipped = canClip ? exC - uxC * toOfs : exC;
  const eyClipped = canClip ? eyC - uyC * toOfs : eyC;

  const startX =
    handleOverride?.end === 'from' ? handleOverride.x : sxClipped;
  const startY =
    handleOverride?.end === 'from' ? handleOverride.y : syClipped;
  const endX = handleOverride?.end === 'to' ? handleOverride.x : exClipped;
  const endY = handleOverride?.end === 'to' ? handleOverride.y : eyClipped;

  // 關係線(#62-76)整體用藍色;member 線統一深灰 (#404040) + 粗度 2.25
  // (粗+黑各 -25% 比純黑 3px 舒服,但仍明顯比關係線重)
  const isRelation = line.category === 'relation';
  const stroke = dragging
    ? '#ff9500'
    : selected
      ? '#007aff'
      : isRelation
        ? '#007aff'
        : '#404040';
  const strokeWidth = dragging ? 4 : selected ? 4 : isRelation ? 1.2 : 2.25;
  // 疏離(distant)專屬 — 點線間距加倍(對齊標準圖),不影響其他 dotted 線條
  const dash =
    line.subType === 'distant'
      ? '2 6'
      : getDasharray(getLineStyleKey(line));

  const midX = (startX + endX) / 2;
  const midY = (startY + endY) / 2;

  // 是否走「自訂幾何」渲染(關係線特殊樣式)
  const useGeometry = RELATION_GEOMETRY_TYPES.has(line.subType);
  // 線段方向單位向量 + 法向量(供雙線/三線/箭頭/中央符號用)
  const dxv = endX - startX;
  const dyv = endY - startY;
  const segLen = Math.hypot(dxv, dyv) || 1;
  const ux = dxv / segLen;
  const uy = dyv / segLen;
  const nx = -uy;
  const ny = ux;
  // 箭頭固定大小 — 像「上下左右」directional pad 那種明顯等邊三角,不再隨線粗細變動
  // 唯一例外:身體/性虐待略大一些,讓視覺重量平衡
  const arrowLen =
    line.subType === 'sexual-abuse' || line.subType === 'physical-abuse' ? 16 : 14;
  const arrowWid =
    line.subType === 'sexual-abuse' || line.subType === 'physical-abuse' ? 14 : 12;
  // 終點箭頭(focus-on / abuse 系列 / negative-focus / caregiver)
  const needArrowEnd =
    line.subType === 'focus-on' ||
    line.subType === 'caregiver' ||
    line.subType === 'negative-focus' ||
    line.subType === 'physical-abuse' ||
    line.subType === 'emotional-abuse' ||
    line.subType === 'sexual-abuse';
  // 起點箭頭 — v1.1 起 caregiver 改單向,沒有 subtype 需要起點箭頭
  const needArrowStart = false;
  // 情緒虐待的箭頭用「空心」(stroke 描邊 + 白色填充),跟身體/性虐待的實心三角區隔
  const arrowEndIsHollow = line.subType === 'emotional-abuse';
  // 照顧者用「雙倒角」(>>) — 額外多畫一個箭頭往後 offset
  const arrowEndIsDouble = line.subType === 'caregiver';
  const doubleArrowGap = 7; // 第二個箭頭往線尾方向 offset 的距離

  // 線條實際終止點 — 端點留 arrowLen 給箭頭,讓尾巴不會從箭頭周圍露出
  // arrowGap=1 微重疊,避免接縫處有空白
  const arrowGap = 1;
  const lineEndX = needArrowEnd ? endX - ux * (arrowLen - arrowGap) : endX;
  const lineEndY = needArrowEnd ? endY - uy * (arrowLen - arrowGap) : endY;
  const lineStartX = needArrowStart ? startX + ux * (arrowLen - arrowGap) : startX;
  const lineStartY = needArrowStart ? startY + uy * (arrowLen - arrowGap) : startY;

  // ===== Arc detour 計算 =====
  // 當同一對人物之間有 member 線(婚姻/親子),關係線改用弧形繞過
  // v1 簡化:只繪單一 bezier(忽略多線/鋸齒/波浪細節),保留終點箭頭
  const ARC_AMOUNT = 40;
  const arcEnabled = !!arcDetour;
  const arcMidX = (startX + endX) / 2;
  const arcMidY = (startY + endY) / 2;
  const arcCtrlX =
    arcDetour === 'right' ? arcMidX + ARC_AMOUNT : arcMidX;
  const arcCtrlY =
    arcDetour === 'up' ? arcMidY - ARC_AMOUNT : arcMidY;
  // bezier 在 t=1 的切線方向(P2-P1),給弧形終點箭頭轉向用
  const arcEndTangentX = endX - arcCtrlX;
  const arcEndTangentY = endY - arcCtrlY;
  const arcEndTangentLen =
    Math.hypot(arcEndTangentX, arcEndTangentY) || 1;
  const arcEndUx = arcEndTangentX / arcEndTangentLen;
  const arcEndUy = arcEndTangentY / arcEndTangentLen;
  // arc 模式下,終點箭頭朝弧線結尾的切線方向
  const arcLineEndX = needArrowEnd
    ? endX - arcEndUx * (arrowLen - arrowGap)
    : endX;
  const arcLineEndY = needArrowEnd
    ? endY - arcEndUy * (arrowLen - arrowGap)
    : endY;
  const arcPath = `M ${startX} ${startY} Q ${arcCtrlX} ${arcCtrlY} ${arcLineEndX} ${arcLineEndY}`;

  return (
    <g data-line-id={line.id}>
      {arcEnabled && !useGeometry && (
        // 弧形 + 非幾何(focus-on 以外的單純線)
        <path
          d={arcPath}
          stroke={stroke}
          strokeWidth={strokeWidth}
          strokeDasharray={dash}
          fill="none"
        />
      )}
      {!arcEnabled && !useGeometry && (
        <line
          x1={startX}
          y1={startY}
          x2={endX}
          y2={endY}
          stroke={stroke}
          strokeWidth={strokeWidth}
          strokeDasharray={dash}
        />
      )}
      {arcEnabled && useGeometry &&
        (() => {
          // ===== 弧形 + 幾何 — 全 15 subtype 沿曲線渲染 =====
          const cx = arcCtrlX;
          const cy = arcCtrlY;
          // 多線(close/fused/close-hostile)用 parallelBezierPath
          // v1.1: connected 已對齊標準圖改單線,走 default arcPath
          if (line.subType === 'close') {
            // 親密 = 雙線(從原本三線減 1)
            const off = 3;
            return (
              <>
                <path d={parallelBezierPath(startX, startY, cx, cy, endX, endY, off)} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
                <path d={parallelBezierPath(startX, startY, cx, cy, endX, endY, -off)} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
              </>
            );
          }
          if (line.subType === 'fused') {
            // 過度緊密 = 三線(從原本四線減 1)
            const off = 5;
            return (
              <>
                <path d={arcPath} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
                <path d={parallelBezierPath(startX, startY, cx, cy, endX, endY, off)} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
                <path d={parallelBezierPath(startX, startY, cx, cy, endX, endY, -off)} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
              </>
            );
          }
          if (line.subType === 'spiritual') {
            // 靈性 = sin + cos 雙波交織(相位差 90°)
            const waves = Math.max(3, Math.floor(segLen / 18));
            return (
              <>
                <path
                  d={wavyPathArcPhase(startX, startY, cx, cy, endX, endY, 5, waves, 'sin')}
                  stroke={stroke}
                  strokeWidth={strokeWidth}
                  fill="none"
                />
                <path
                  d={wavyPathArcPhase(startX, startY, cx, cy, endX, endY, 5, waves, 'cos')}
                  stroke={stroke}
                  strokeWidth={strokeWidth}
                  fill="none"
                />
              </>
            );
          }
          if (line.subType === 'close-hostile') {
            const off = 5;
            return (
              <>
                <path d={parallelBezierPath(startX, startY, cx, cy, endX, endY, off)} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
                <path d={parallelBezierPath(startX, startY, cx, cy, endX, endY, -off)} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
                <path d={zigzagPathArc(startX, startY, cx, cy, endX, endY, 3, 8)} stroke={stroke} strokeWidth={1.2} fill="none" strokeLinejoin="miter" />
              </>
            );
          }
          if (line.subType === 'sexual-abuse') {
            // 性虐待 = 鋸齒 + 上下兩條平行線 + 實心箭頭(身體+親密 組合)
            const off = 6;
            return (
              <>
                <path d={parallelBezierPath(startX, startY, cx, cy, endX, endY, off)} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
                <path d={parallelBezierPath(startX, startY, cx, cy, endX, endY, -off)} stroke={stroke} strokeWidth={strokeWidth} fill="none" />
                <path
                  d={zigzagPathArc(startX, startY, cx, cy, arcLineEndX, arcLineEndY, 4, 10)}
                  stroke={stroke}
                  strokeWidth={2.4}
                  fill="none"
                  strokeLinejoin="miter"
                />
              </>
            );
          }
          if (
            line.subType === 'hostile' ||
            line.subType === 'negative-focus' ||
            line.subType === 'physical-abuse' ||
            line.subType === 'emotional-abuse'
          ) {
            const zigW =
              line.subType === 'emotional-abuse' ? 1
                : line.subType === 'physical-abuse' ? 3
                  : strokeWidth;
            return (
              <path
                d={zigzagPathArc(startX, startY, cx, cy, arcLineEndX, arcLineEndY, 5, 10)}
                stroke={stroke}
                strokeWidth={zigW}
                fill="none"
                strokeLinejoin="miter"
              />
            );
          }
          // 其餘(connected / focus-on / caregiver / cutoff / cutoff-repaired):單一 bezier
          return (
            <path
              d={`M ${startX} ${startY} Q ${cx} ${cy} ${arcLineEndX} ${arcLineEndY}`}
              stroke={stroke}
              strokeWidth={strokeWidth}
              fill="none"
            />
          );
        })()}
      {!arcEnabled && useGeometry &&
        (() => {
          // #62 連結(connected)— 單線(對齊標準圖,從雙線減為單線)
          if (line.subType === 'connected') {
            return (
              <line
                x1={startX}
                y1={startY}
                x2={endX}
                y2={endY}
                stroke={stroke}
                strokeWidth={strokeWidth}
              />
            );
          }
          // #63 親密(close)— 雙線(從三線減 1)
          if (line.subType === 'close') {
            const off = 3;
            return (
              <>
                <line x1={startX + nx * off} y1={startY + ny * off} x2={endX + nx * off} y2={endY + ny * off} stroke={stroke} strokeWidth={strokeWidth} />
                <line x1={startX - nx * off} y1={startY - ny * off} x2={endX - nx * off} y2={endY - ny * off} stroke={stroke} strokeWidth={strokeWidth} />
              </>
            );
          }
          // #64 過度緊密(fused)— 三線(從四線減 1)
          if (line.subType === 'fused') {
            const off = 5;
            return (
              <>
                <line x1={startX} y1={startY} x2={endX} y2={endY} stroke={stroke} strokeWidth={strokeWidth} />
                <line x1={startX + nx * off} y1={startY + ny * off} x2={endX + nx * off} y2={endY + ny * off} stroke={stroke} strokeWidth={strokeWidth} />
                <line x1={startX - nx * off} y1={startY - ny * off} x2={endX - nx * off} y2={endY - ny * off} stroke={stroke} strokeWidth={strokeWidth} />
              </>
            );
          }
          // #65 靈性連結(spiritual)— sin + cos 雙波交織(相位差 90°)
          if (line.subType === 'spiritual') {
            const waves = Math.max(3, Math.floor(segLen / 18));
            return (
              <>
                <path
                  d={wavyPathStraightPhase(startX, startY, endX, endY, 5, waves, 'sin')}
                  stroke={stroke}
                  strokeWidth={strokeWidth}
                  fill="none"
                />
                <path
                  d={wavyPathStraightPhase(startX, startY, endX, endY, 5, waves, 'cos')}
                  stroke={stroke}
                  strokeWidth={strokeWidth}
                  fill="none"
                />
              </>
            );
          }
          // #69 親密-敵意(close-hostile)— 雙線 + 中央鋸齒,無箭頭
          if (line.subType === 'close-hostile') {
            const off = 5;
            return (
              <>
                <line x1={startX + nx * off} y1={startY + ny * off} x2={endX + nx * off} y2={endY + ny * off} stroke={stroke} strokeWidth={strokeWidth} />
                <line x1={startX - nx * off} y1={startY - ny * off} x2={endX - nx * off} y2={endY - ny * off} stroke={stroke} strokeWidth={strokeWidth} />
                <path d={zigzagPath(startX, startY, endX, endY, 3, 8)} stroke={stroke} strokeWidth={1.2} fill="none" strokeLinejoin="miter" />
              </>
            );
          }
          // #73 性虐待(sexual-abuse)— 鋸齒 + 上下兩條平行線 + 實心箭頭(身體+親密 組合)
          if (line.subType === 'sexual-abuse') {
            const off = 6;
            return (
              <>
                <line x1={startX + nx * off} y1={startY + ny * off} x2={lineEndX + nx * off} y2={lineEndY + ny * off} stroke={stroke} strokeWidth={strokeWidth} />
                <line x1={startX - nx * off} y1={startY - ny * off} x2={lineEndX - nx * off} y2={lineEndY - ny * off} stroke={stroke} strokeWidth={strokeWidth} />
                <path
                  d={zigzagPath(startX, startY, lineEndX, lineEndY, 4, 10)}
                  stroke={stroke}
                  strokeWidth={2.4}
                  fill="none"
                  strokeLinejoin="miter"
                />
              </>
            );
          }
          // 鋸齒系列(hostile / negative-focus / physical-abuse / emotional-abuse)
          // 振幅/波長一致,粗細不同;有箭頭的尾端用 lineEndX/Y(縮短留給箭頭)
          if (
            line.subType === 'hostile' ||
            line.subType === 'negative-focus' ||
            line.subType === 'physical-abuse' ||
            line.subType === 'emotional-abuse'
          ) {
            const zigW =
              line.subType === 'emotional-abuse' ? 1
                : line.subType === 'physical-abuse' ? 3
                  : strokeWidth; // hostile / negative-focus 用預設
            return (
              <path
                d={zigzagPath(startX, startY, lineEndX, lineEndY, 5, 10)}
                stroke={stroke}
                strokeWidth={zigW}
                fill="none"
                strokeLinejoin="miter"
              />
            );
          }
          // 其餘(cutoff / cutoff-repaired / focus-on / caregiver):直線 + 中央/端點符號
          // 用 lineStartX/Y → lineEndX/Y,有箭頭那端會自動縮短
          return (
            <line
              x1={lineStartX}
              y1={lineStartY}
              x2={lineEndX}
              y2={lineEndY}
              stroke={stroke}
              strokeWidth={strokeWidth}
            />
          );
        })()}
      {/* 中央符號:cutoff(雙短橫)/ cutoff-repaired(菱形)
          Arc 模式時用 bezier midpoint(t=0.5) */}
      {useGeometry && (line.subType === 'cutoff' || line.subType === 'cutoff-repaired') &&
        (() => {
          // Bezier 在 t=0.5 的點:0.25 start + 0.5 ctrl + 0.25 end
          const mX = arcEnabled
            ? 0.25 * startX + 0.5 * arcCtrlX + 0.25 * endX
            : midX;
          const mY = arcEnabled
            ? 0.25 * startY + 0.5 * arcCtrlY + 0.25 * endY
            : midY;
          if (line.subType === 'cutoff') {
            return (
              <g>
                {[-3, 3].map((off) => (
                  <line
                    key={off}
                    x1={mX + ux * off + nx * 6}
                    y1={mY + uy * off + ny * 6}
                    x2={mX + ux * off - nx * 6}
                    y2={mY + uy * off - ny * 6}
                    stroke={stroke}
                    strokeWidth={2}
                  />
                ))}
              </g>
            );
          }
          return (
            <circle
              cx={mX}
              cy={mY}
              r={5}
              fill="#fff"
              stroke={stroke}
              strokeWidth={1.6}
            />
          );
        })()}
      {/* 終點箭頭 — 直線模式
          - 預設:實心填滿(#1d1d1f)
          - 情緒虐待:空心(stroke 描邊 + 白填),跟身體虐待視覺對比
          - 照顧者:雙倒角(>>)— 再多畫一個往線尾方向 offset 的箭頭 */}
      {!arcEnabled && useGeometry && needArrowEnd && (
        <>
          <polygon
            points={`${endX},${endY} ${endX - ux * arrowLen - nx * arrowWid * 0.5},${endY - uy * arrowLen - ny * arrowWid * 0.5} ${endX - ux * arrowLen + nx * arrowWid * 0.5},${endY - uy * arrowLen + ny * arrowWid * 0.5}`}
            fill={arrowEndIsHollow ? '#ffffff' : '#1d1d1f'}
            stroke={arrowEndIsHollow ? '#1d1d1f' : 'none'}
            strokeWidth={arrowEndIsHollow ? 1.4 : 0}
            strokeLinejoin="miter"
          />
          {arrowEndIsDouble && (() => {
            // 第二個箭頭往線起點方向 offset doubleArrowGap,形成 >> 樣式
            const ex2 = endX - ux * doubleArrowGap;
            const ey2 = endY - uy * doubleArrowGap;
            return (
              <polygon
                points={`${ex2},${ey2} ${ex2 - ux * arrowLen - nx * arrowWid * 0.5},${ey2 - uy * arrowLen - ny * arrowWid * 0.5} ${ex2 - ux * arrowLen + nx * arrowWid * 0.5},${ey2 - uy * arrowLen + ny * arrowWid * 0.5}`}
                fill="#1d1d1f"
              />
            );
          })()}
        </>
      )}
      {/* 起點箭頭(v1.1 已停用 — caregiver 改單向) */}
      {!arcEnabled && useGeometry && needArrowStart && (
        <polygon
          points={`${startX},${startY} ${startX + ux * arrowLen - nx * arrowWid * 0.5},${startY + uy * arrowLen - ny * arrowWid * 0.5} ${startX + ux * arrowLen + nx * arrowWid * 0.5},${startY + uy * arrowLen + ny * arrowWid * 0.5}`}
          fill="#1d1d1f"
        />
      )}
      {/* Arc 模式終點箭頭(用切線方向定向) — 同樣支援空心 / 雙倒角 */}
      {arcEnabled && needArrowEnd && (() => {
        const aNx = -arcEndUy;
        const aNy = arcEndUx;
        return (
          <>
            <polygon
              points={`${endX},${endY} ${endX - arcEndUx * arrowLen - aNx * arrowWid * 0.5},${endY - arcEndUy * arrowLen - aNy * arrowWid * 0.5} ${endX - arcEndUx * arrowLen + aNx * arrowWid * 0.5},${endY - arcEndUy * arrowLen + aNy * arrowWid * 0.5}`}
              fill={arrowEndIsHollow ? '#ffffff' : '#1d1d1f'}
              stroke={arrowEndIsHollow ? '#1d1d1f' : 'none'}
              strokeWidth={arrowEndIsHollow ? 1.4 : 0}
              strokeLinejoin="miter"
            />
            {arrowEndIsDouble && (() => {
              const ex2 = endX - arcEndUx * doubleArrowGap;
              const ey2 = endY - arcEndUy * doubleArrowGap;
              return (
                <polygon
                  points={`${ex2},${ey2} ${ex2 - arcEndUx * arrowLen - aNx * arrowWid * 0.5},${ey2 - arcEndUy * arrowLen - aNy * arrowWid * 0.5} ${ex2 - arcEndUx * arrowLen + aNx * arrowWid * 0.5},${ey2 - arcEndUy * arrowLen + aNy * arrowWid * 0.5}`}
                  fill="#1d1d1f"
                />
              );
            })()}
          </>
        );
      })()}
      {/* Hit area — arc 模式時用沿弧線的 bezier path,否則用直線
          (原本永遠用直線,弧線視覺彎上去之後直線 hit area 抓不到 → 點不到弧) */}
      {arcEnabled ? (
        <path
          d={`M ${startX} ${startY} Q ${arcCtrlX} ${arcCtrlY} ${endX} ${endY}`}
          stroke="transparent"
          strokeWidth={18}
          fill="none"
          onPointerDown={onLinePointerDown}
          onDoubleClick={(e) => {
            e.stopPropagation();
            enterEditNote();
            onLineDoubleClick(e);
          }}
          style={{ cursor: dragging ? 'grabbing' : 'grab' }}
        />
      ) : (
        <line
          x1={startX}
          y1={startY}
          x2={endX}
          y2={endY}
          stroke="transparent"
          strokeWidth={18}
          onPointerDown={onLinePointerDown}
          onDoubleClick={(e) => {
            e.stopPropagation();
            // 點兩下進入編輯備注 — 原本的「循環切換 subType」已停用
            enterEditNote();
            // 仍呼叫 prop callback,讓父層可選擇做其他事(目前 Canvas 不做)
            onLineDoubleClick(e);
          }}
          style={{ cursor: dragging ? 'grabbing' : 'grab' }}
        />
      )}
      {/* 編輯備注模式 — 輸入框浮在線中央上方 */}
      {editingNote && !dragging && (
        <foreignObject
          x={midX - 80}
          y={midY - 26}
          width={160}
          height={26}
        >
          <input
            type="text"
            value={noteDraft}
            autoFocus
            onChange={(e) => setNoteDraft(e.target.value)}
            onBlur={commitNote}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') commitNote();
              if (e.key === 'Escape') cancelNote();
            }}
            onPointerDown={(e) => e.stopPropagation()}
            placeholder={t('lineProps.notePlaceholder')}
            style={{
              width: '100%',
              padding: '2px 6px',
              fontSize: 12,
              border: '1px solid #007aff',
              borderRadius: 4,
              fontFamily: 'inherit',
              textAlign: 'center',
              boxSizing: 'border-box',
            }}
          />
        </foreignObject>
      )}
      {/* 非編輯模式 — line.note 直接寫在線上(1.6.1):文字中心壓在線的中點,
          白色外框蓋掉底下那段線,線穿過去也讀得清楚。弧線用弧的中點(t=0.5)。
          data-line-note:匯出「隱藏關係細節」靠它把備註拿掉。 */}
      {!editingNote && line.note && !dragging && (() => {
        const lines = line.note.split('\n').slice(0, 10).map((l) =>
          l.length > 20 ? l.slice(0, 19) + '…' : l,
        );
        if (lines.length === 0) return null;
        const lineHeight = 14;
        // 斷絕 / 修復的符號畫在正中央,字往起點挪,不蓋住符號
        const tt = line.subType === 'cutoff' || line.subType === 'cutoff-repaired' ? 0.3 : 0.5;
        const noteX = arcEnabled
          ? (1 - tt) ** 2 * startX + 2 * (1 - tt) * tt * arcCtrlX + tt ** 2 * endX
          : startX + (endX - startX) * tt;
        const noteY = arcEnabled
          ? (1 - tt) ** 2 * startY + 2 * (1 - tt) * tt * arcCtrlY + tt ** 2 * endY
          : startY + (endY - startY) * tt;
        // 有標號徽章(半徑 7.5)時,備註往下挪到徽章下方
        const hasBadge = line.category === 'relation' && line.order != null;
        const firstY = hasBadge ? noteY + 18 : noteY - ((lines.length - 1) * lineHeight) / 2;
        return (
          <text
            data-line-note=""
            x={noteX}
            y={firstY}
            textAnchor="middle"
            dominantBaseline="central"
            fontSize={11}
            fill="#6e6e73"
            stroke="#ffffff"
            strokeWidth={4}
            strokeLinejoin="round"
            paintOrder="stroke"
            style={{ userSelect: 'none', pointerEvents: 'none' }}
          >
            {lines.map((l, i) => (
              <tspan key={i} x={noteX} dy={i === 0 ? 0 : lineHeight}>
                {l || ' '}
              </tspan>
            ))}
          </text>
        );
      })()}

      {/* 互動關係線標號(純標記):小圓徽章壓在線的中點(斷絕類 t=0.3);
          有備註時備註整段往下挪到徽章下方,兩者不重疊。 */}
      {line.category === 'relation' && line.order != null && !dragging && (() => {
        const tt = line.subType === 'cutoff' || line.subType === 'cutoff-repaired' ? 0.3 : 0.5;
        const bx = arcEnabled
          ? (1 - tt) ** 2 * startX + 2 * (1 - tt) * tt * arcCtrlX + tt ** 2 * endX
          : startX + (endX - startX) * tt;
        const by = arcEnabled
          ? (1 - tt) ** 2 * startY + 2 * (1 - tt) * tt * arcCtrlY + tt ** 2 * endY
          : startY + (endY - startY) * tt;
        return (
          <g data-relation-order={line.order} style={{ pointerEvents: 'none' }}>
            <circle cx={bx} cy={by} r={7.5} fill="#ffffff" stroke="#6e6e73" strokeWidth={1.3} />
            <text
              x={bx}
              y={by}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={10}
              fontWeight={600}
              fill="#6e6e73"
              style={{ userSelect: 'none' }}
            >
              {line.order}
            </text>
          </g>
        );
      })()}

      {/* × 刪除按鈕(線選中時浮在線中央偏上) */}
      {selected && onDelete && !dragging && (
        <DeleteButton
          cx={midX + 18}
          cy={midY - 18}
          onClick={onDelete}
          title={t('canvas.deleteLineTip')}
        />
      )}
    </g>
  );
}
