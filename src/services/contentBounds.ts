// 圖面內容外框 —— 「適應視窗」與「開檔置中」共用同一份,兩者看到的範圍才會一致
import type { Genogram } from '../types/genogram';
import { personZone } from '../components/Canvas/forkGeometry';
import { UNIT_HALF_H, UNIT_HALF_W } from '../components/Canvas/unitBox';
import { householdPoints } from './householdShape';

export type ContentBounds = { minX: number; minY: number; maxX: number; maxY: number };

/** 姓名文字常比符號寬,左右多留一點 */
const LABEL_SIDE_MARGIN = 20;
/** 單位盒下方的備註文字 */
const UNIT_NOTE_MARGIN = 20;

/** 人物(含姓名文字區)、網絡單位、生態圈頂點、同住圈頂點的外框;什麼都沒有回 null */
export function contentBounds(
  c: Pick<Genogram, 'persons' | 'networkUnits' | 'ecosystems' | 'households'>,
): ContentBounds | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const add = (x1: number, y1: number, x2: number, y2: number) => {
    minX = Math.min(minX, x1);
    minY = Math.min(minY, y1);
    maxX = Math.max(maxX, x2);
    maxY = Math.max(maxY, y2);
  };
  for (const p of c.persons) {
    const z = personZone(p);
    const hw =
      p.shape === 'institution' ? UNIT_HALF_W : z.maxX - p.position.x + LABEL_SIDE_MARGIN;
    const top = p.shape === 'institution' ? Math.min(z.minY, p.position.y - UNIT_HALF_H) : z.minY;
    add(p.position.x - hw, top, p.position.x + hw, z.maxY);
  }
  for (const u of c.networkUnits ?? []) {
    add(
      u.position.x - UNIT_HALF_W,
      u.position.y - UNIT_HALF_H,
      u.position.x + UNIT_HALF_W,
      u.position.y + UNIT_HALF_H + UNIT_NOTE_MARGIN,
    );
  }
  for (const e of c.ecosystems ?? []) {
    for (const pt of e.points) add(pt.x, pt.y, pt.x, pt.y);
  }
  for (const h of c.households ?? []) {
    for (const pt of householdPoints(h, c.persons, c.networkUnits)) add(pt.x, pt.y, pt.x, pt.y);
  }
  if (minX === Infinity) return null;
  return { minX, minY, maxX, maxY };
}
