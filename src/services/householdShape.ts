// 同住圈的形狀(1.5.0 與生態圈統一操作):
// 沒有自訂頂點時,圈由成員位置自動算出,成員移動就跟著動;
// 使用者在編輯模式拖過把手後,把當下的頂點固定成 points,之後行為與生態圈相同。
//
// 自動形狀(1.7.0):沿著成員走、繞開不是成員的人。
//   ① 底稿 = 成員(符號+姓名文字區)外框加內距的矩形 —— 沒有人擋路時就是這個矩形
//   ② 在 8px 格點上挖掉非成員(外加間隙),再去掉窄於 40px 的細條
//   ③ 成員被切開時,用「避開非成員、少轉彎」的最短路徑接起來,通道加寬成至少 40px
//   ④ 非成員被整圈包在中間時,從他那裡往外開一個缺口(不挖洞:圈仍是一個簡單多邊形,
//      固定成 points、拖把手、判斷圈內有誰都照舊)
//   ⑤ 沿格子描出輪廓(只有水平/垂直邊);超過 16 個頂點才簡化,簡化後再驗一次不包到非成員
// 轉角圓弧在渲染時做(roundedPolygonPath),頂點本身維持直角,拖把手的直角規則照常可用。
import type { Household, NetworkUnit, Person } from '../types/genogram';
import { personZone, type Zone } from '../components/Canvas/forkGeometry';
import { UNIT_HALF_H, UNIT_HALF_W } from '../components/Canvas/unitBox';

type Pt = { x: number; y: number };

/** 成員符號+文字區外的內距 */
export const HOUSEHOLD_PADDING = 18;
/** 非成員符號+文字區外要留的間隙 */
export const HOUSEHOLD_GAP = 12;
/** 轉角圓弧半徑 */
export const HOUSEHOLD_CORNER_RADIUS = 16;
/** 自動形狀的頂點上限(固定成 points 時也是這組) */
export const HOUSEHOLD_MAX_VERTICES = 16;

const CELL = 8;
/** 通道可以繞到成員外框外多遠(格) */
const MARGIN_CELLS = 16;
/** 窄於 (2r+1) 格 = 40px 的細條當雜訊去掉 */
const OPEN_R = 2;
/** 通道半寬(格):空間夠就 7 格寬(56px) */
const CORRIDOR_R = 3;
/** 通道最窄的半寬:先要求 5 格寬(40px),擠不過才再縮 */
const CORRIDOR_MIN_RADII = [2, 1, 0];
/** 少轉彎:每轉一次彎等於多走 6 格 */
const TURN_COST = 6;
/** 網絡單位盒下方的備註文字 */
const UNIT_NOTE_MARGIN = 20;

// ==================== 區域 ====================

/** 人物佔的區域:符號+下方姓名文字;機構形狀用單位盒的寬 */
export function personBox(p: Pick<Person, 'position' | 'shape'>): Zone {
  const z = personZone(p);
  if (p.shape !== 'institution') return z;
  return {
    minX: p.position.x - UNIT_HALF_W,
    maxX: p.position.x + UNIT_HALF_W,
    minY: Math.min(z.minY, p.position.y - UNIT_HALF_H),
    maxY: z.maxY,
  };
}

export function networkUnitBox(u: Pick<NetworkUnit, 'position'>): Zone {
  return {
    minX: u.position.x - UNIT_HALF_W,
    maxX: u.position.x + UNIT_HALF_W,
    minY: u.position.y - UNIT_HALF_H,
    maxY: u.position.y + UNIT_HALF_H + UNIT_NOTE_MARGIN,
  };
}

const grow = (z: Zone, d: number): Zone => ({
  minX: z.minX - d,
  maxX: z.maxX + d,
  minY: z.minY - d,
  maxY: z.maxY + d,
});
const overlaps = (a: Zone, b: Zone) =>
  a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;

function unionZone(zs: Zone[]): Zone {
  return zs.reduce((u, z) => ({
    minX: Math.min(u.minX, z.minX),
    maxX: Math.max(u.maxX, z.maxX),
    minY: Math.min(u.minY, z.minY),
    maxY: Math.max(u.maxY, z.maxY),
  }));
}

/** 會影響形狀的範圍(成員外框 + 通道可繞的距離);範圍外的人不必看 */
function reach(memberZones: Zone[]): Zone {
  return grow(unionZone(memberZones.map((z) => grow(z, HOUSEHOLD_PADDING))), (MARGIN_CELLS + 1) * CELL);
}

// ==================== 格點工具 ====================

export type Grid = { W: number; H: number; x0: number; y0: number };

/** 方形視窗的 min(侵蝕)/ max(膨脹);格外一律當 0 */
function boxFilter(src: Uint8Array, g: Grid, r: number, mode: 'min' | 'max'): Uint8Array {
  if (r <= 0) return src.slice();
  const { W, H } = g;
  const tmp = new Uint8Array(W * H);
  const out = new Uint8Array(W * H);
  const full = 2 * r + 1;
  const pre = new Int32Array(Math.max(W, H) + 1);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) pre[i + 1] = pre[i] + src[j * W + i];
    for (let i = 0; i < W; i++) {
      const a = Math.max(0, i - r);
      const b = Math.min(W, i + r + 1);
      const s = pre[b] - pre[a];
      tmp[j * W + i] = mode === 'min' ? (s === full ? 1 : 0) : s > 0 ? 1 : 0;
    }
  }
  for (let i = 0; i < W; i++) {
    for (let j = 0; j < H; j++) pre[j + 1] = pre[j] + tmp[j * W + i];
    for (let j = 0; j < H; j++) {
      const a = Math.max(0, j - r);
      const b = Math.min(H, j + r + 1);
      const s = pre[b] - pre[a];
      out[j * W + i] = mode === 'min' ? (s === full ? 1 : 0) : s > 0 ? 1 : 0;
    }
  }
  return out;
}

/** 到最近種子格的棋盤距離;edgeIsSeed = 格外也算種子(通道不貼格邊) */
function chessDistance(seed: Uint8Array, g: Grid, edgeIsSeed = true): Int32Array {
  const { W, H } = g;
  const d = new Int32Array(W * H);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const k = j * W + i;
      d[k] = seed[k] ? 0 : edgeIsSeed ? Math.min(i + 1, W - i, j + 1, H - j) : W + H;
    }
  }
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const k = j * W + i;
      let v = d[k];
      if (i > 0) v = Math.min(v, d[k - 1] + 1);
      if (j > 0) {
        v = Math.min(v, d[k - W] + 1);
        if (i > 0) v = Math.min(v, d[k - W - 1] + 1);
        if (i < W - 1) v = Math.min(v, d[k - W + 1] + 1);
      }
      d[k] = v;
    }
  }
  for (let j = H - 1; j >= 0; j--) {
    for (let i = W - 1; i >= 0; i--) {
      const k = j * W + i;
      let v = d[k];
      if (i < W - 1) v = Math.min(v, d[k + 1] + 1);
      if (j < H - 1) {
        v = Math.min(v, d[k + W] + 1);
        if (i < W - 1) v = Math.min(v, d[k + W + 1] + 1);
        if (i > 0) v = Math.min(v, d[k + W - 1] + 1);
      }
      d[k] = v;
    }
  }
  return d;
}

/** 4 連通標號;不在 mask 內 = -1 */
function label4(mask: Uint8Array, g: Grid): Int32Array {
  const { W, H } = g;
  const lab = new Int32Array(W * H).fill(-1);
  const stack: number[] = [];
  let next = 0;
  for (let s = 0; s < W * H; s++) {
    if (!mask[s] || lab[s] >= 0) continue;
    lab[s] = next;
    stack.push(s);
    while (stack.length) {
      const k = stack.pop()!;
      const i = k % W;
      if (i > 0 && mask[k - 1] && lab[k - 1] < 0) { lab[k - 1] = next; stack.push(k - 1); }
      if (i < W - 1 && mask[k + 1] && lab[k + 1] < 0) { lab[k + 1] = next; stack.push(k + 1); }
      if (k >= W && mask[k - W] && lab[k - W] < 0) { lab[k - W] = next; stack.push(k - W); }
      if (k < W * (H - 1) && mask[k + W] && lab[k + W] < 0) { lab[k + W] = next; stack.push(k + W); }
    }
    next++;
  }
  return lab;
}

const DX = [1, 0, -1, 0];
const DY = [0, 1, 0, -1];

/**
 * 多源最短路(Dial 桶佇列):每走進一格花 cost[k](1..maxCost),每轉一次彎 +TURN_COST。
 * 回傳從某個起點到第一個目標格的路徑(格索引),找不到回 null。
 */
function shortestPath(
  g: Grid,
  source: Uint8Array,
  pass: Uint8Array,
  target: Uint8Array,
  cost: Uint8Array,
  maxCost: number,
): number[] | null {
  const { W, H } = g;
  const N = W * H;
  const dist = new Int32Array(N * 4).fill(0x3fffffff);
  const prev = new Int32Array(N * 4).fill(-1);
  const maxStep = maxCost + TURN_COST;
  const buckets: number[][] = Array.from({ length: maxStep + 1 }, () => []);
  let pending = 0;
  for (let k = 0; k < N; k++) {
    if (!source[k]) continue;
    for (let d = 0; d < 4; d++) {
      dist[k * 4 + d] = 0;
      buckets[0].push(k * 4 + d);
      pending++;
    }
  }
  let c = 0;
  while (pending > 0) {
    const bucket = buckets[c % (maxStep + 1)];
    while (bucket.length) {
      const s = bucket.pop()!;
      pending--;
      if (dist[s] !== c) continue;
      const k = s >> 2;
      const d = s & 3;
      if (target[k]) {
        const path: number[] = [];
        for (let t = s; t >= 0; t = prev[t]) path.push(t >> 2);
        return path.reverse();
      }
      const i = k % W;
      const j = (k - i) / W;
      for (let nd = 0; nd < 4; nd++) {
        const ni = i + DX[nd];
        const nj = j + DY[nd];
        if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
        const nk = nj * W + ni;
        if (!pass[nk] && !target[nk]) continue;
        const nc = c + cost[nk] + (nd === d ? 0 : TURN_COST);
        const ns = nk * 4 + nd;
        if (nc < dist[ns]) {
          dist[ns] = nc;
          prev[ns] = s;
          buckets[nc % (maxStep + 1)].push(ns);
          pending++;
        }
      }
    }
    c++;
  }
  return null;
}

// ==================== 自動形狀 ====================

/**
 * 依成員區域與障礙區域(非成員、網絡單位)算出同住圈頂點,順時針(畫面座標 y 向下)。
 * 純函式,同輸入同輸出。
 */
export function householdShapeFromZones(memberZones: Zone[], obstacleZones: Zone[]): Pt[] {
  if (memberZones.length === 0) return [];
  const padded = memberZones.map((z) => grow(z, HOUSEHOLD_PADDING));
  const bb = unionZone(padded);
  const fallback = (): Pt[] => [
    { x: bb.minX, y: bb.minY },
    { x: bb.maxX, y: bb.minY },
    { x: bb.maxX, y: bb.maxY },
    { x: bb.minX, y: bb.maxY },
  ];

  const ci0 = Math.floor(bb.minX / CELL) - MARGIN_CELLS;
  const cj0 = Math.floor(bb.minY / CELL) - MARGIN_CELLS;
  const g: Grid = {
    W: Math.ceil(bb.maxX / CELL) + MARGIN_CELLS - ci0,
    H: Math.ceil(bb.maxY / CELL) + MARGIN_CELLS - cj0,
    x0: ci0 * CELL,
    y0: cj0 * CELL,
  };
  const { W, H } = g;
  const N = W * H;

  // 區域 → 格(外擴取整:有碰到就算)
  const mark = (arr: Uint8Array, z: Zone) => {
    const i0 = Math.max(0, Math.floor((z.minX - g.x0) / CELL));
    const i1 = Math.min(W - 1, Math.ceil((z.maxX - g.x0) / CELL) - 1);
    const j0 = Math.max(0, Math.floor((z.minY - g.y0) / CELL));
    const j1 = Math.min(H - 1, Math.ceil((z.maxY - g.y0) / CELL) - 1);
    for (let j = j0; j <= j1; j++) arr.fill(1, j * W + i0, j * W + i1 + 1);
  };
  const base = new Uint8Array(N); // 底稿矩形
  mark(base, bb);
  const mcore = new Uint8Array(N); // 成員本體(一定要在圈內)
  memberZones.forEach((z) => mark(mcore, z));
  const forb = new Uint8Array(N); // 非成員+間隙
  const fcore = new Uint8Array(N); // 非成員本體(一定要在圈外)
  const obstacles = obstacleZones.filter((z) => overlaps(grow(z, HOUSEHOLD_GAP), { minX: g.x0, minY: g.y0, maxX: g.x0 + W * CELL, maxY: g.y0 + H * CELL }));
  obstacles.forEach((z) => {
    mark(forb, grow(z, HOUSEHOLD_GAP));
    mark(fcore, z);
  });
  // 每位成員取中心格當代表(用來判斷是否連通)
  const memberCell = memberZones.map((z) => {
    const i = Math.min(W - 1, Math.max(0, Math.floor(((z.minX + z.maxX) / 2 - g.x0) / CELL)));
    const j = Math.min(H - 1, Math.max(0, Math.floor(((z.minY + z.maxY) / 2 - g.y0) / CELL)));
    return j * W + i;
  });

  const cut = new Uint8Array(N); // 為了不包住非成員而開的缺口
  let region: Uint8Array = new Uint8Array(N);
  let connected = true;

  for (let iter = 0; ; iter++) {
    const blocked = new Uint8Array(N);
    for (let k = 0; k < N; k++) blocked[k] = forb[k] | cut[k];
    // ② 底稿挖掉障礙,去細條(內距被擠成細條也一併去掉,免得邊上掛小尾巴),再補回成員本體
    const r0 = new Uint8Array(N);
    for (let k = 0; k < N; k++) r0[k] = base[k] && !blocked[k] ? 1 : 0;
    region = boxFilter(boxFilter(r0, g, OPEN_R, 'min'), g, OPEN_R, 'max');
    for (let k = 0; k < N; k++) if (mcore[k] && !fcore[k] && !cut[k]) region[k] = 1;
    // ③ 成員連成一塊
    connected = connectMembers(region, blocked, memberCell, g);
    // 只留有成員的那一塊
    const lab = label4(region, g);
    const keep = new Set(memberCell.map((k) => lab[k]).filter((l) => l >= 0));
    for (let k = 0; k < N; k++) if (region[k] && !keep.has(lab[k])) region[k] = 0;
    fixPinches(region, blocked, mcore, g);
    // ④ 洞:空的填掉;包住非成員的開缺口
    const holes = findHoles(region, g);
    const obstacleHoles: number[][] = [];
    for (const h of holes) {
      if (h.some((k) => blocked[k])) obstacleHoles.push(h);
      else for (const k of h) region[k] = 1;
    }
    // 最後一輪不再開缺口(開了也沒機會重算)
    if (obstacleHoles.length === 0 || iter === 4) break;
    let opened = false;
    for (const h of obstacleHoles) opened = openNotch(region, h, mcore, cut, memberCell, g) || opened;
    if (!opened) break;
  }
  if (!connected) return fallback();

  const raw = traceOutline(region, g);
  if (raw.length < 4) return fallback();
  return simplifyChecked(raw, memberZones, obstacles);
}

/** ③ 把被切開的成員用通道接起來(會改 region);接不起來回 false */
function connectMembers(region: Uint8Array, blocked: Uint8Array, memberCell: number[], g: Grid): boolean {
  const N = g.W * g.H;
  const clearance = chessDistance(blocked, g);
  for (let guard = 0; guard < memberCell.length; guard++) {
    const lab = label4(region, g);
    const comps = [...new Set(memberCell.map((k) => lab[k]).filter((l) => l >= 0))];
    if (comps.length <= 1) return true;
    const start = comps[0];
    const others = new Set(comps.slice(1));
    let joined = false;
    for (const rMin of CORRIDOR_MIN_RADII) {
      // 一次搜尋:寬度夠 rMin 的格子都能走,但離障礙不到 CORRIDOR_R 的格子加價 → 有寬路就走寬路
      const source = new Uint8Array(N), pass = new Uint8Array(N), target = new Uint8Array(N), cost = new Uint8Array(N);
      for (let k = 0; k < N; k++) pass[k] = region[k] || clearance[k] > rMin ? 1 : 0;
      // 先用連通標號確認這個寬度接得到別塊,接不到就不必跑整趟搜尋
      const reachLab = label4(pass, g);
      const startReach = reachLab[memberCell.find((k) => lab[k] === start)!];
      if (!memberCell.some((k) => others.has(lab[k]) && reachLab[k] === startReach)) continue;
      const isOther = new Uint8Array(Math.max(...comps) + 1);
      for (const l of others) isOther[l] = 1;
      for (let k = 0; k < N; k++) {
        const l = lab[k];
        source[k] = l === start ? 1 : 0;
        target[k] = l >= 0 && isOther[l] ? 1 : 0;
        cost[k] = region[k] ? 1 : 1 + Math.max(0, CORRIDOR_R + 1 - clearance[k]);
      }
      const path = shortestPath(g, source, pass, target, cost, CORRIDOR_R + 2);
      if (!path) continue;
      const corridor = new Uint8Array(N);
      let r = CORRIDOR_R;
      for (const k of path) {
        if (!region[k]) {
          corridor[k] = 1;
          r = Math.min(r, clearance[k] - 1); // 整條通道同一個寬度,最窄處說了算
        }
      }
      const wide = boxFilter(corridor, g, r, 'max');
      for (let k = 0; k < N; k++) if (wide[k] && !blocked[k]) region[k] = 1;
      joined = true;
      break;
    }
    if (!joined) return false;
  }
  return false;
}

/** 兩格只靠斜角相接(輪廓會自己碰自己)→ 補一格,補不了就拿掉一格 */
function fixPinches(region: Uint8Array, blocked: Uint8Array, mcore: Uint8Array, g: Grid) {
  const { W, H } = g;
  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    for (let j = 0; j < H - 1; j++) {
      for (let i = 0; i < W - 1; i++) {
        const a = j * W + i, b = a + 1, c = a + W, d = c + 1;
        let empty: number[] | null = null;
        let full: number[] | null = null;
        if (region[a] && region[d] && !region[b] && !region[c]) { empty = [b, c]; full = [a, d]; }
        else if (region[b] && region[c] && !region[a] && !region[d]) { empty = [a, d]; full = [b, c]; }
        if (!empty || !full) continue;
        const add = empty.find((k) => !blocked[k]);
        const drop = full.find((k) => !mcore[k]);
        if (add !== undefined) region[add] = 1;
        else if (drop !== undefined) region[drop] = 0;
        else continue;
        changed = true;
      }
    }
    if (!changed) return;
  }
}

/** 圈內被整圈圍住的空格(4 連通,碰不到格邊) */
function findHoles(region: Uint8Array, g: Grid): number[][] {
  const { W, H } = g;
  const outside = new Uint8Array(W * H);
  const stack: number[] = [];
  for (let k = 0; k < W * H; k++) {
    const i = k % W, j = (k - i) / W;
    if ((i === 0 || j === 0 || i === W - 1 || j === H - 1) && !region[k]) {
      outside[k] = 1;
      stack.push(k);
    }
  }
  while (stack.length) {
    const k = stack.pop()!;
    const i = k % W;
    const nb = [i > 0 ? k - 1 : -1, i < W - 1 ? k + 1 : -1, k >= W ? k - W : -1, k < W * (H - 1) ? k + W : -1];
    for (const n of nb) if (n >= 0 && !region[n] && !outside[n]) { outside[n] = 1; stack.push(n); }
  }
  const inner = new Uint8Array(W * H);
  for (let k = 0; k < W * H; k++) inner[k] = !region[k] && !outside[k] ? 1 : 0;
  const lab = label4(inner, g);
  const holes: number[][] = [];
  for (let k = 0; k < W * H; k++) if (lab[k] >= 0) (holes[lab[k]] ??= []).push(k);
  return holes;
}

/**
 * ④ 被圍住的非成員:往外開缺口。先試四個方向的直缺口(寬度 = 洞寬,看起來像凹進去),
 * 不碰到成員本體、成員仍連成一塊、拿掉的面積最少者勝;都不行再走一條避開成員的窄缺口。
 */
function openNotch(
  region: Uint8Array,
  hole: number[],
  mcore: Uint8Array,
  cut: Uint8Array,
  memberCell: number[],
  g: Grid,
): boolean {
  const { W, H } = g;
  let i0 = W, i1 = -1, j0 = H, j1 = -1;
  for (const k of hole) {
    const i = k % W, j = (k - i) / W;
    i0 = Math.min(i0, i); i1 = Math.max(i1, i);
    j0 = Math.min(j0, j); j1 = Math.max(j1, j);
  }
  const ranges: [number, number, number, number][] = [
    [i0, i1, 0, j0 - 1], // 上
    [i0, i1, j1 + 1, H - 1], // 下
    [0, i0 - 1, j0, j1], // 左
    [i1 + 1, W - 1, j0, j1], // 右
  ];
  let best: number[] | null = null;
  for (const [a, b, c, d] of ranges) {
    const cells: number[] = [];
    let ok = true;
    for (let j = c; j <= d && ok; j++) {
      for (let i = a; i <= b; i++) {
        const k = j * W + i;
        if (region[k] && mcore[k]) { ok = false; break; }
        cells.push(k);
      }
    }
    if (!ok) continue;
    const removed = cells.filter((k) => region[k]).length;
    if (best && removed >= best.filter((k) => region[k]).length) continue;
    const trial = region.slice();
    for (const k of cells) trial[k] = 0;
    const lab = label4(trial, g);
    if (new Set(memberCell.map((k) => lab[k])).size !== 1) continue;
    best = cells;
  }
  if (!best) {
    // 窄缺口:3 格寬,盡量少切到圈;路徑先試離成員本體 3 格(缺口邊與成員還隔 1 格),擠不過再貼近
    const near = chessDistance(mcore, g, false);
    const inHole = new Uint8Array(W * H);
    for (const k of hole) inHole[k] = 1;
    let path: number[] | null = null;
    for (const keep of [2, 1, 0]) {
      const pass = new Uint8Array(W * H), edge = new Uint8Array(W * H), cost = new Uint8Array(W * H);
      for (let k = 0; k < W * H; k++) {
        const i = k % W, j = (k - i) / W;
        pass[k] = near[k] > keep ? 1 : 0;
        edge[k] = i === 0 || j === 0 || i === W - 1 || j === H - 1 ? 1 : 0;
        // 切到圈的格比較貴;離成員不到 4 格也加價,缺口盡量走在兩人正中間
        cost[k] = (region[k] ? 3 : 1) + Math.max(0, 4 - near[k]);
      }
      path = shortestPath(g, inHole, pass, edge, cost, 7);
      if (path) break;
    }
    if (!path) return false;
    const line = new Uint8Array(W * H);
    for (const k of path) line[k] = 1;
    const wide = boxFilter(line, g, 1, 'max');
    best = [];
    for (let k = 0; k < W * H; k++) if (wide[k] && !mcore[k]) best.push(k);
  }
  for (const k of best) cut[k] = 1;
  for (const k of hole) cut[k] = 1;
  return true;
}

/** ⑤ 沿格邊描輪廓(順時針),只留轉角。cell = 每格邊長(畫筆圈用 60) */
export function traceOutline(region: Uint8Array, g: Grid, cell: number = CELL): Pt[] {
  const { W, H } = g;
  const VW = W + 1;
  const next = new Int32Array(VW * (H + 1)).fill(-1);
  const at = (i: number, j: number) => (i >= 0 && j >= 0 && i < W && j < H ? region[j * W + i] : 0);
  let start = -1;
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      if (!region[j * W + i]) continue;
      if (start < 0) start = j * VW + i;
      if (!at(i, j - 1)) next[j * VW + i] = j * VW + i + 1;
      if (!at(i + 1, j)) next[j * VW + i + 1] = (j + 1) * VW + i + 1;
      if (!at(i, j + 1)) next[(j + 1) * VW + i + 1] = (j + 1) * VW + i;
      if (!at(i - 1, j)) next[(j + 1) * VW + i] = j * VW + i;
    }
  }
  if (start < 0) return [];
  const loop: number[] = [];
  let v = start;
  for (let guard = 0; guard <= VW * (H + 1); guard++) {
    loop.push(v);
    v = next[v];
    if (v < 0 || v === start) break;
  }
  const pts: Pt[] = [];
  const n = loop.length;
  for (let idx = 0; idx < n; idx++) {
    const a = loop[(idx - 1 + n) % n], b = loop[idx], c = loop[(idx + 1) % n];
    const dx1 = (b % VW) - (a % VW), dy1 = Math.floor(b / VW) - Math.floor(a / VW);
    const dx2 = (c % VW) - (b % VW), dy2 = Math.floor(c / VW) - Math.floor(b / VW);
    if (dx1 === dx2 && dy1 === dy2) continue; // 直行不是轉角
    pts.push({ x: g.x0 + (b % VW) * cell, y: g.y0 + Math.floor(b / VW) * cell });
  }
  return pts;
}

// ==================== 簡化與驗證 ====================

function pointIn(x: number, y: number, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** 線段有沒有穿進矩形內部(碰到邊不算) */
function segmentCrossesRect(a: Pt, b: Pt, z: Zone): boolean {
  const e = 0.01;
  const minX = z.minX + e, maxX = z.maxX - e, minY = z.minY + e, maxY = z.maxY - e;
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  const clip = (p: number, q: number) => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
    else { if (t < t0) return false; if (t < t1) t1 = t; }
    return true;
  };
  return clip(-dx, a.x - minX) && clip(dx, maxX - a.x) && clip(-dy, a.y - minY) && clip(dy, maxY - a.y) && t0 < t1;
}

const corners = (z: Zone): Pt[] => [
  { x: z.minX, y: z.minY },
  { x: z.maxX, y: z.minY },
  { x: z.maxX, y: z.maxY },
  { x: z.minX, y: z.maxY },
  { x: (z.minX + z.maxX) / 2, y: (z.minY + z.maxY) / 2 },
];

function edgesCross(poly: Pt[], z: Zone): boolean {
  return poly.some((a, i) => segmentCrossesRect(a, poly[(i + 1) % poly.length], z));
}

/** 矩形整個在多邊形外(不碰邊) */
export function zoneOutside(poly: Pt[], z: Zone): boolean {
  return !corners(z).some((q) => pointIn(q.x, q.y, poly)) && !edgesCross(poly, z);
}
export function zoneInside(poly: Pt[], z: Zone): boolean {
  return corners(z).every((q) => pointIn(q.x, q.y, poly)) && !edgesCross(poly, z);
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

function rdp(pts: Pt[], eps: number): Pt[] {
  if (pts.length < 3) return pts;
  const a = pts[0], b = pts[pts.length - 1];
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  let far = -1, farD = -1;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = Math.abs((b.x - a.x) * (a.y - pts[i].y) - (a.x - pts[i].x) * (b.y - a.y)) / len;
    if (d > farD) { farD = d; far = i; }
  }
  if (farD <= eps) return [a, b];
  const left = rdp(pts.slice(0, far + 1), eps);
  return [...left.slice(0, -1), ...rdp(pts.slice(far), eps)];
}

/** 去掉重複點與共線點(含原路折返的零寬尖刺) */
function normalize(poly: Pt[]): Pt[] {
  let cur = poly;
  for (let guard = 0; guard < 4; guard++) {
    const out: Pt[] = [];
    const n = cur.length;
    for (let i = 0; i < n; i++) {
      const a = cur[(i - 1 + n) % n], b = cur[i], c = cur[(i + 1) % n];
      if (b.x === c.x && b.y === c.y) continue;
      if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) === 0) continue;
      out.push(b);
    }
    if (out.length === cur.length) return out;
    cur = out;
  }
  return cur;
}

/**
 * 去掉小台階(長度 ≤ maxLen 的邊,前後兩邊同向):把前一段或後一段整條平移過去,
 * 邊仍只有水平/垂直。每一步都要通過 ok 才採用。
 */
function removeJogs(poly: Pt[], ok: (p: Pt[]) => boolean, maxLen: number): Pt[] {
  let cur = poly;
  for (let guard = 0; guard < 64 && cur.length > 4; guard++) {
    const n = cur.length;
    const len = (i: number) => Math.hypot(cur[(i + 1) % n].x - cur[i].x, cur[(i + 1) % n].y - cur[i].y);
    const order = [...cur.keys()].filter((i) => len(i) <= maxLen).sort((a, b) => len(a) - len(b) || a - b);
    let next: Pt[] | null = null;
    for (const i of order) {
      const i0 = (i - 1 + n) % n, i2 = (i + 1) % n, i3 = (i + 2) % n;
      const v0 = cur[i0], v1 = cur[i], v2 = cur[i2], v3 = cur[i3];
      const s01 = { x: Math.sign(v1.x - v0.x), y: Math.sign(v1.y - v0.y) };
      const s23 = { x: Math.sign(v3.x - v2.x), y: Math.sign(v3.y - v2.y) };
      if (s01.x !== s23.x || s01.y !== s23.y) continue;
      const jx = v2.x - v1.x, jy = v2.y - v1.y;
      // A:後一段往回平移(v3 跟著動);B:前一段往前平移(v0 跟著動)。先試面積變動小的
      const shiftNext = () => cur.map((q, k) => (k === i3 ? { x: q.x - jx, y: q.y - jy } : k === i || k === i2 ? null : q));
      const shiftPrev = () => cur.map((q, k) => (k === i0 ? { x: q.x + jx, y: q.y + jy } : k === i || k === i2 ? null : q));
      const tries = len(i2) <= len(i0) ? [shiftNext, shiftPrev] : [shiftPrev, shiftNext];
      for (const t of tries) {
        const cand = normalize(t().filter((q): q is Pt => q !== null));
        if (cand.length >= 4 && ok(cand)) { next = cand; break; }
      }
      if (next) break;
    }
    if (!next) break;
    cur = next;
  }
  return cur;
}

/**
 * 先去掉 ≤ 2 格的小台階(邊仍水平/垂直);頂點仍超過上限才用 RDP 簡化。
 * 每一步都驗:成員整個在內、非成員整個在外、不自相交。
 */
function simplifyChecked(raw: Pt[], memberZones: Zone[], obstacles: Zone[]): Pt[] {
  const ok = (poly: Pt[]) =>
    poly.length >= 3 &&
    isSimple(poly) &&
    memberZones.every((z) => zoneInside(poly, z)) &&
    obstacles.every((z) => zoneOutside(poly, z));
  const clean = raw.length > 4 ? removeJogs(raw, ok, 2 * CELL) : raw;
  if (clean.length <= HOUSEHOLD_MAX_VERTICES) return clean;
  // 以離起點最遠的點切成兩段,分別簡化
  let far = 0, farD = -1;
  clean.forEach((q, i) => {
    const d = Math.hypot(q.x - clean[0].x, q.y - clean[0].y);
    if (d > farD) { farD = d; far = i; }
  });
  let best = clean;
  for (const eps of [4, 8, 12, 16, 24, 32, 48]) {
    const a = rdp(clean.slice(0, far + 1), eps);
    const b = rdp([...clean.slice(far), clean[0]], eps);
    const poly = [...a.slice(0, -1), ...b.slice(0, -1)];
    if (!ok(poly)) continue;
    if (poly.length < best.length) best = poly;
    if (poly.length <= HOUSEHOLD_MAX_VERTICES) return poly;
  }
  return best;
}

// ==================== 對外介面 ====================

/**
 * 自動形狀。others = 不是成員的人物(可含成員,會自動略過同一物件);units = 網絡單位。
 */
export function householdAutoPoints(
  members: Pick<Person, 'position' | 'shape'>[],
  others: Pick<Person, 'position' | 'shape'>[] = [],
  units: Pick<NetworkUnit, 'position'>[] = [],
): Pt[] {
  const memberSet = new Set(members);
  return householdShapeFromZones(
    members.map(personBox),
    [...others.filter((o) => !memberSet.has(o)).map(personBox), ...units.map(networkUnitBox)],
  );
}

// 依座標快取:畫布每次重繪、適應視窗都會問,同一組座標只算一次
const cache = new Map<string, Pt[]>();
const CACHE_MAX = 200;
const zoneKey = (z: Zone) => `${z.minX},${z.minY},${z.maxX},${z.maxY}`;

/** 畫布實際要畫的頂點:自訂優先,否則自動(繞開非成員與網絡單位) */
export function householdPoints(
  hh: Household,
  persons: Pick<Person, 'id' | 'position' | 'shape'>[],
  units: Pick<NetworkUnit, 'position'>[] = [],
): Pt[] {
  if (hh.points && hh.points.length >= 3) return hh.points;
  const ids = new Set(hh.memberIds);
  const memberZones = persons.filter((p) => ids.has(p.id)).map(personBox);
  if (memberZones.length === 0) return [];
  const area = reach(memberZones);
  const obstacles = [
    ...persons.filter((p) => !ids.has(p.id)).map(personBox),
    ...units.map(networkUnitBox),
  ].filter((z) => overlaps(grow(z, HOUSEHOLD_GAP), area));
  const key = memberZones.map(zoneKey).join(';') + '|' + obstacles.map(zoneKey).join(';');
  const hit = cache.get(key);
  if (hit) return hit;
  const pts = householdShapeFromZones(memberZones, obstacles);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, pts);
  return pts;
}

// ==================== 渲染輔助 ====================

const fmt = (n: number) => String(Math.round(n * 100) / 100);

/**
 * 圓角多邊形路徑:每個頂點用二次曲線轉彎,半徑不超過相鄰兩邊長的一半。
 * 頂點本身不變(把手仍放在原頂點)。
 */
export function roundedPolygonPath(points: Pt[], radius: number): string {
  const n = points.length;
  if (n < 3) return '';
  const parts: string[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = points[(i - 1 + n) % n], p1 = points[i], p2 = points[(i + 1) % n];
    const d1 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    const d2 = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const r = Math.max(0, Math.min(radius, d1 / 2, d2 / 2));
    const a = d1 ? { x: p1.x + ((p0.x - p1.x) * r) / d1, y: p1.y + ((p0.y - p1.y) * r) / d1 } : p1;
    const b = d2 ? { x: p1.x + ((p2.x - p1.x) * r) / d2, y: p1.y + ((p2.y - p1.y) * r) / d2 } : p1;
    parts.push(`${i === 0 ? 'M' : 'L'}${fmt(a.x)},${fmt(a.y)} Q${fmt(p1.x)},${fmt(p1.y)} ${fmt(b.x)},${fmt(b.y)}`);
  }
  return parts.join(' ') + ' Z';
}

/**
 * 標籤位置:最上方(容許 24px 內)最長的水平邊中點;沒有水平邊就用最高點的平均。
 * 形狀變複雜時標籤仍落在「上緣主要那一段」,不會跑到小凸起上。
 */
export function zoneLabelAnchor(points: Pt[]): { x: number; y: number } {
  const minY = Math.min(...points.map((q) => q.y));
  let bestX = 0, bestY = 0, bestLen = -1;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    if (a.y !== b.y || a.y > minY + 24) continue;
    const len = Math.abs(b.x - a.x);
    if (len > bestLen) {
      bestLen = len;
      bestX = (a.x + b.x) / 2;
      bestY = a.y;
    }
  }
  if (bestLen >= 0) return { x: bestX, y: bestY - 10 };
  const top = points.filter((q) => q.y === minY);
  return { x: top.reduce((s, q) => s + q.x, 0) / Math.max(1, top.length), y: minY - 10 };
}
