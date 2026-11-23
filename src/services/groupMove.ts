// 群組移動時哪些圈要跟著走(拖曳與方向鍵共用)
//
// 同住圈沒有自訂形狀時本來就由成員即時算出,會自己跟著;有自訂形狀(points)的是絕對座標,
// 要在這裡判斷要不要一起位移。生態圈沒有成員欄位,用「圈內有誰」判斷。
import type { Genogram } from '../types/genogram';
import { pointInPolygon } from '../store/genogramStore';

type Pt = { x: number; y: number };
export type CarriedCircles = {
  /** 原始頂點(拖曳開始時),位移一律從這裡算,不累加誤差 */
  households: { id: string; points: Pt[] }[];
  ecosystems: { id: string; points: Pt[] }[];
};

const EMPTY: CarriedCircles = { households: [], ecosystems: [] };

/**
 * 規則:
 * - 只在「群組移動」(人物+單位合計 ≥ 2)時才帶圈 —— 單獨拖一個人仍可把他拖出圈外
 * - 同住圈:有自訂形狀,且成員全部都在移動集合內
 * - 生態圈:幾何上落在圈內的人物與網絡單位至少一個,且全部都在移動集合內
 */
export function circlesToCarry(
  c: Pick<Genogram, 'persons' | 'networkUnits' | 'ecosystems' | 'households'>,
  personIds: readonly string[],
  unitIds: readonly string[],
): CarriedCircles {
  if (personIds.length + unitIds.length < 2) return EMPTY;
  const movingPersons = new Set(personIds);
  const movingUnits = new Set(unitIds);

  const households = (c.households ?? [])
    .filter(
      (h) =>
        !!h.points &&
        h.points.length >= 3 &&
        h.memberIds.length > 0 &&
        h.memberIds.every((id) => movingPersons.has(id)),
    )
    .map((h) => ({ id: h.id, points: h.points! }));

  const ecosystems = (c.ecosystems ?? [])
    .filter((e) => {
      if (e.points.length < 3) return false;
      const insidePersons = c.persons.filter((p) =>
        pointInPolygon(p.position.x, p.position.y, e.points),
      );
      const insideUnits = (c.networkUnits ?? []).filter((u) =>
        pointInPolygon(u.position.x, u.position.y, e.points),
      );
      if (insidePersons.length + insideUnits.length === 0) return false;
      return (
        insidePersons.every((p) => movingPersons.has(p.id)) &&
        insideUnits.every((u) => movingUnits.has(u.id))
      );
    })
    .map((e) => ({ id: e.id, points: e.points }));

  return { households, ecosystems };
}

export function shiftPoints(points: readonly Pt[], dx: number, dy: number): Pt[] {
  return points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
}

/** 放手 snap 之後,群組實際的位移量:以第一個人(沒有人就第一個單位)的「現在位置 − 原始位置」為準 */
export function appliedOffset(
  c: Pick<Genogram, 'persons' | 'networkUnits'> | null | undefined,
  origPersons: readonly { id: string; x: number; y: number }[],
  origUnits: readonly { id: string; x: number; y: number }[],
): [number, number] {
  if (!c) return [0, 0];
  for (const op of origPersons) {
    const p = c.persons.find((x) => x.id === op.id);
    if (p) return [p.position.x - op.x, p.position.y - op.y];
  }
  for (const op of origUnits) {
    const u = (c.networkUnits ?? []).find((x) => x.id === op.id);
    if (u) return [u.position.x - op.x, u.position.y - op.y];
  }
  return [0, 0];
}
