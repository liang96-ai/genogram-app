// 多段婚姻自動標序號(1.6.1)。
// 同一個人有兩段以上伴侶關係時,每條線標 1、2、3。順序 = 畫布上伴侶由左到右(家系圖慣例:
// 時間由左往右排);想調順序就把伴侶拖到另一邊。使用者也可在線上自填序號(Line.order),
// 有填就用填的(可與自動混用、可重號、單段也顯示)。純函式,不改資料。
import type { Line, Person } from '../types/genogram';
import { MARRIAGE_SUBTYPES } from './relationKinds';

export type MarriageOrderBadge = { personId: string; n: number };

export function marriageOrderBadges(persons: Person[], lines: Line[]): Map<string, MarriageOrderBadge> {
  const byId = new Map(persons.map((p) => [p.id, p]));
  const partnerLines = lines.filter(
    (l) => MARRIAGE_SUBTYPES.has(l.subType) && byId.has(l.fromPersonId) && byId.has(l.toPersonId),
  );
  const perPerson = new Map<string, Line[]>();
  for (const l of partnerLines) {
    for (const pid of [l.fromPersonId, l.toPersonId]) {
      const list = perPerson.get(pid) ?? [];
      list.push(l);
      perPerson.set(pid, list);
    }
  }
  const out = new Map<string, MarriageOrderBadge & { count: number }>();
  for (const [pid, list] of perPerson) {
    if (list.length < 2) continue;
    const partnerX = (l: Line) => byId.get(l.fromPersonId === pid ? l.toPersonId : l.fromPersonId)!.position.x;
    const sorted = [...list].sort((x, y) => partnerX(x) - partnerX(y) || x.id.localeCompare(y.id));
    sorted.forEach((l, i) => {
      const prev = out.get(l.id);
      // 兩人都有多段婚姻時,標「婚姻比較多的那位」的序號
      if (!prev || list.length > prev.count) out.set(l.id, { personId: pid, n: i + 1, count: list.length });
    });
  }
  const result = new Map([...out].map(([id, { personId, n }]) => [id, { personId, n }]));
  // 手動序號覆蓋;徽章掛在自動結果那端,否則掛婚姻較多的那位(平手掛 fromPersonId)
  for (const l of partnerLines) {
    if (l.order == null) continue;
    const auto = result.get(l.id);
    const cf = perPerson.get(l.fromPersonId)?.length ?? 0;
    const ct = perPerson.get(l.toPersonId)?.length ?? 0;
    const personId = auto?.personId ?? (ct > cf ? l.toPersonId : l.fromPersonId);
    result.set(l.id, { personId, n: l.order });
  }
  return result;
}

/**
 * 使用者在 Tab2 幫一條婚姻線選序號(n = undefined 代表「自動」)。
 * 只動「徽章掛在同一人」的那幾段婚姻:
 * - 選數字:其他段先固定成目前顯示的號碼,撞號的那段往後推一號,又撞到就再推,一路類推。
 * - 選自動:這個人的所有婚姻一起回到「由左到右」自動編號。
 * 回傳新的 lines(只改 order);不是婚姻線就只改那一條。
 */
export function pickMarriageOrder(
  persons: Person[],
  lines: Line[],
  lineId: string,
  n: number | undefined,
): Line[] {
  const target = lines.find((l) => l.id === lineId);
  if (!target) return lines;
  if (!MARRIAGE_SUBTYPES.has(target.subType)) {
    return lines.map((l) => (l.id === lineId ? { ...l, order: n } : l));
  }
  const badges = marriageOrderBadges(persons, lines);
  const owner = badges.get(lineId)?.personId ?? target.fromPersonId;
  const group = lines.filter(
    (l) => l.id === lineId || (MARRIAGE_SUBTYPES.has(l.subType) && badges.get(l.id)?.personId === owner),
  );
  const ids = new Set(group.map((l) => l.id));
  if (n == null) {
    return lines.map((l) => (ids.has(l.id) ? { ...l, order: undefined } : l));
  }
  // 其他段目前顯示的號碼(依號碼由小到大,同號依 id 固定順序)
  const others = group
    .filter((l) => l.id !== lineId)
    .map((l) => ({ id: l.id, n: badges.get(l.id)?.n ?? l.order ?? 0 }))
    .sort((a, b) => a.n - b.n || a.id.localeCompare(b.id));
  // 由小到大逐段放:號碼被占走就往後找下一個空號(舊檔若本來就重號也一併拆開)
  const placed = new Map<string, number>([[lineId, n]]);
  const used = new Set<number>([n]);
  for (const o of others) {
    let k = Math.max(1, o.n);
    while (used.has(k)) k += 1;
    used.add(k);
    placed.set(o.id, k);
  }
  return lines.map((l) => (placed.has(l.id) ? { ...l, order: placed.get(l.id) } : l));
}
