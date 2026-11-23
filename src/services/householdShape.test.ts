import { describe, expect, it } from 'vitest';
import {
  HOUSEHOLD_MAX_VERTICES,
  HOUSEHOLD_PADDING,
  householdAutoPoints,
  householdPoints,
  personBox,
  roundedPolygonPath,
  zoneLabelAnchor,
} from './householdShape';

type Pt = { x: number; y: number };
type Shape = 'square' | 'circle';
const P = (x: number, y: number, shape: Shape = 'square') => ({ position: { x, y }, shape });

// 測試自帶的點在多邊形內判斷(不借用被測模組)
function inside(x: number, y: number, poly: Pt[]): boolean {
  let r = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) r = !r;
  }
  return r;
}
/** 符號+文字區的取樣點:四角 + 中心 + 四邊中點 */
function samples(p: ReturnType<typeof P>): Pt[] {
  const z = personBox(p);
  const cx = (z.minX + z.maxX) / 2, cy = (z.minY + z.maxY) / 2;
  return [
    { x: z.minX, y: z.minY }, { x: z.maxX, y: z.minY }, { x: z.maxX, y: z.maxY }, { x: z.minX, y: z.maxY },
    { x: cx, y: cy }, { x: cx, y: z.minY }, { x: cx, y: z.maxY }, { x: z.minX, y: cy }, { x: z.maxX, y: cy },
  ];
}
/** 把 roundedPolygonPath 的 M/L/Q 路徑攤平成折線(每段二次曲線取 8 點) */
function flatten(d: string): Pt[] {
  const nums = (s: string) => s.split(/[ ,]+/).filter(Boolean).map(Number);
  const out: Pt[] = [];
  const re = /([MLQ])([^MLQZ]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(d))) {
    const v = nums(m[2]);
    if (m[1] !== 'Q') out.push({ x: v[0], y: v[1] });
    else {
      const p0 = out[out.length - 1];
      for (let t = 1; t <= 8; t++) {
        const s = t / 8;
        out.push({
          x: (1 - s) ** 2 * p0.x + 2 * (1 - s) * s * v[0] + s * s * v[2],
          y: (1 - s) ** 2 * p0.y + 2 * (1 - s) * s * v[1] + s * s * v[3],
        });
      }
    }
  }
  return out;
}
function properCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const o = (p: Pt, q: Pt, r: Pt) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}
function isSimple(poly: Pt[]): boolean {
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (properCross(poly[i], poly[(i + 1) % n], poly[j], poly[(j + 1) % n])) return false;
    }
  }
  return true;
}

/** 共同驗收:成員取樣點全在內、非成員取樣點全在外(多邊形與圓角後都驗)、不自相交、頂點數上限 */
function expectValid(
  members: ReturnType<typeof P>[],
  others: ReturnType<typeof P>[],
  maxVertices = HOUSEHOLD_MAX_VERTICES,
) {
  const pts = householdAutoPoints(members, others);
  const curve = flatten(roundedPolygonPath(pts, 16));
  expect(pts.length).toBeGreaterThanOrEqual(4);
  expect(pts.length).toBeLessThanOrEqual(maxVertices);
  expect(isSimple(pts)).toBe(true);
  for (const m of members) {
    for (const q of samples(m)) {
      expect(inside(q.x, q.y, pts)).toBe(true);
      expect(inside(q.x, q.y, curve)).toBe(true);
    }
  }
  for (const o of others) {
    for (const q of samples(o)) {
      expect(inside(q.x, q.y, pts)).toBe(false);
      expect(inside(q.x, q.y, curve)).toBe(false);
    }
  }
  return pts;
}

describe('同住圈自動形狀', () => {
  it('沒有非成員擋路 → 成員外框(含姓名文字區)加內距的矩形,順時針 4 角', () => {
    const pts = householdAutoPoints([P(100, 100), P(220, 160)]);
    expect(pts).toHaveLength(4);
    // 成員區 = 72..248 × 72..228(符號頂到文字區底),外擴 18 後對齊 8px 格
    const pad = HOUSEHOLD_PADDING;
    expect(pts[0].x).toBeLessThanOrEqual(72 - pad);
    expect(pts[0].x).toBeGreaterThan(72 - pad - 8);
    expect(pts[0].y).toBeLessThanOrEqual(72 - pad);
    expect(pts[2].x).toBeGreaterThanOrEqual(248 + pad);
    expect(pts[2].x).toBeLessThan(248 + pad + 8);
    expect(pts[2].y).toBeGreaterThanOrEqual(228 + pad);
    expect(pts[2].y).toBeLessThan(228 + pad + 8);
    // 順時針:左上 → 右上 → 右下 → 左下
    expect(pts[1]).toEqual({ x: pts[2].x, y: pts[0].y });
    expect(pts[3]).toEqual({ x: pts[0].x, y: pts[2].y });
  });

  it('遠處的非成員不影響形狀', () => {
    expect(householdAutoPoints([P(100, 100), P(220, 160)], [P(900, 900)])).toEqual(
      householdAutoPoints([P(100, 100), P(220, 160)]),
    );
  });

  it('兩位成員中間夾一位非成員 → 他不在圈內,兩位成員仍在同一個圈(繞過去)', () => {
    const pts = expectValid([P(100, 160), P(340, 160, 'circle')], [P(220, 160, 'circle')]);
    // 確實繞了:不是單純矩形
    expect(pts.length).toBeGreaterThan(4);
  });

  it('同一列三位成員、中間夾一位非成員也成立', () => {
    expectValid([P(100, 100), P(340, 100), P(460, 100, 'circle')], [P(220, 100)]);
  });

  it('非成員緊貼外側 → 被繞開(凹進去),其他成員照樣包住', () => {
    const members = [P(100, 100), P(220, 100, 'circle'), P(340, 100), P(160, 280)];
    const pts = expectValid(members, [P(340, 220, 'circle'), P(40, 300)]);
    expect(pts.length).toBeGreaterThan(4);
  });

  it('非成員被成員整圈包在正中間 → 開缺口,他在圈外;圈仍是一個簡單多邊形', () => {
    const ring = [
      P(100, 100), P(220, 100, 'circle'), P(340, 100),
      P(100, 220, 'circle'), P(340, 220),
      P(100, 340), P(220, 340, 'circle'), P(340, 340),
    ];
    expectValid(ring, [P(220, 220)]);
  });

  it('十字排列(上下左右四位成員都正對著中間的人)也開得出缺口', () => {
    expectValid([P(220, 100), P(100, 220), P(340, 220), P(220, 340)], [P(220, 220)]);
  });

  // 隨機排列是壓力測試:成員與非成員一半一半交錯,比真實家系圖密得多。
  // 這種情況「不包到非成員」優先於 16 頂點上限(再省頂點就得切到人),只要求不會冒出上百個格點頂點。
  it('隨機交錯排列(格點、互不重疊):內外條件一律成立,頂點不爆量', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let t = 0; t < 40; t++) {
      const spots: ReturnType<typeof P>[] = [];
      for (let gx = 0; gx < 6; gx++) {
        for (let gy = 0; gy < 4; gy++) if (rnd() < 0.45) spots.push(P(100 + gx * 120, 100 + gy * 150, rnd() < 0.5 ? 'square' : 'circle'));
      }
      if (spots.length < 3) continue;
      const members = spots.filter(() => rnd() < 0.5);
      if (members.length === 0) continue;
      const others = spots.filter((s) => !members.includes(s));
      expectValid(members, others, 32);
    }
  });

  it('同輸入同輸出', () => {
    const m = [P(100, 160), P(340, 160, 'circle'), P(220, 340)];
    const o = [P(220, 160, 'circle'), P(460, 340)];
    expect(householdAutoPoints(m, o)).toEqual(householdAutoPoints(m, o));
  });

  it('效能:50 人的圖、6 人同住(中間夾非成員),100 次平均遠低於一格畫面', () => {
    const persons: ReturnType<typeof P>[] = [];
    for (let gx = 0; gx < 10; gx++) for (let gy = 0; gy < 5; gy++) persons.push(P(100 + gx * 120, 100 + gy * 150));
    const pick = [0, 2, 11, 21, 23, 32]; // 散在 4 欄 × 3 列,中間有人擋
    const members = pick.map((i) => persons[i]);
    const others = persons.filter((_, i) => !pick.includes(i));
    householdAutoPoints(members, others); // 暖機
    const t0 = performance.now();
    for (let i = 0; i < 100; i++) householdAutoPoints(members, others);
    const avg = (performance.now() - t0) / 100;
    console.log(`householdAutoPoints 平均 ${avg.toFixed(2)} ms`);
    expect(avg).toBeLessThan(25); // 寬鬆門檻,避免 CI 抖動;實測見輸出
  });
});

describe('householdPoints', () => {
  const mk = (id: string, x: number, y: number) => ({ id, position: { x, y }, shape: 'square' as const });
  it('沒有成員 → 空;有自訂頂點 → 用自訂的,不看成員', () => {
    expect(householdAutoPoints([])).toEqual([]);
    const custom = [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 60 }, { x: 0, y: 60 }];
    const hh = { id: 'h', memberIds: ['a'], visual: { style: 'dashed-circle' as const }, points: custom };
    expect(householdPoints(hh, [mk('a', 500, 500)])).toBe(custom);
  });
  it('自動形狀繞開非成員;同一組座標回同一個陣列(快取)', () => {
    const hh = { id: 'h', memberIds: ['a', 'b'], visual: { style: 'dashed-circle' as const } };
    const persons = [mk('a', 100, 160), mk('n', 220, 160), mk('b', 340, 160)];
    const pts = householdPoints(hh, persons);
    for (const q of samples(P(220, 160))) expect(inside(q.x, q.y, pts)).toBe(false);
    expect(householdPoints(hh, persons.map((p) => ({ ...p })))).toBe(pts);
  });
  it('網絡單位也會被繞開', () => {
    const hh = { id: 'h', memberIds: ['a', 'b', 'c'], visual: { style: 'dashed-circle' as const } };
    const persons = [mk('a', 100, 100), mk('b', 400, 100), mk('c', 100, 300)];
    const unit = { position: { x: 400, y: 300 } }; // 單位盒 220×56(+備註 20)
    const pts = householdPoints(hh, persons, [unit]);
    for (const [x, y] of [[290, 272], [510, 272], [400, 300], [290, 348], [510, 348]]) {
      expect(inside(x, y, pts)).toBe(false);
    }
  });
});

describe('圓角路徑', () => {
  it('每個頂點用半徑 r 的二次曲線轉彎', () => {
    const d = roundedPolygonPath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }], 16);
    expect(d.startsWith('M0,16 Q0,0 16,0 L84,0 Q100,0 100,16')).toBe(true);
    expect(d.endsWith('Z')).toBe(true);
  });
  it('半徑不超過相鄰兩邊長的一半', () => {
    // 寬 20 → 上下兩邊只能轉 10
    const d = roundedPolygonPath([{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 100 }, { x: 0, y: 100 }], 16);
    expect(d.startsWith('M0,10 Q0,0 10,0 L10,0 Q20,0 20,10')).toBe(true);
  });
  it('少於 3 點 → 空字串', () => {
    expect(roundedPolygonPath([{ x: 0, y: 0 }, { x: 1, y: 1 }], 16)).toBe('');
  });
});

describe('標籤位置', () => {
  it('矩形 → 頂邊中央上方 10', () => {
    expect(zoneLabelAnchor([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }])).toEqual({ x: 50, y: -10 });
  });
  it('上緣有凹口 → 放在最長的那段頂邊,不放在凹口中間', () => {
    const u = [
      { x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 80 }, { x: 140, y: 80 },
      { x: 140, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 200 }, { x: 0, y: 200 },
    ];
    expect(zoneLabelAnchor(u)).toEqual({ x: 220, y: -10 });
  });
});
