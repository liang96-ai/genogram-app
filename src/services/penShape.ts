// 畫筆圈(生態圈):畫的時候跟著手走,放開後整理成直角形狀(吸附 60px 格線),
// 外觀再由 ZonePolygon 畫成圓角,跟同住圈一樣。
// 做法:把手畫的封閉線當範圍,一格有三成以上被圈到就算「圈內」,
// 留最大一塊、補洞、補對角相接,再沿格邊描輪廓。手抖只會影響邊緣一兩格,不會變鋸齒線。
import { traceOutline, type Grid } from './householdShape';

type Pt = { x: number; y: number };

/** 一格被圈到幾成以上算圈內 */
const COVER = 0.3;

function inside(x: number, y: number, poly: Pt[]): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

/** 手畫的線頭尾夠近 → 算封閉(跟舊版一樣寬鬆:3 格) */
export function isClosedStroke(raw: Pt[], grid: number): boolean {
  if (raw.length < 3) return false;
  const a = raw[0], b = raw[raw.length - 1];
  return Math.hypot(a.x - b.x, a.y - b.y) <= grid * 3;
}

/** 畫的時候加點:離上一點太近就不加(少一點抖動,也少一點點數) */
export function appendStrokePoint(raw: Pt[], p: Pt, minDist: number): Pt[] {
  const last = raw[raw.length - 1];
  if (last && Math.hypot(p.x - last.x, p.y - last.y) < minDist) return raw;
  return [...raw, p];
}

/** 預覽線:用中點二次曲線串起來,看起來像筆畫 */
export function strokePreviewPath(raw: Pt[]): string {
  if (raw.length === 0) return '';
  if (raw.length < 3) return `M${raw.map((p) => `${p.x},${p.y}`).join(' L')}`;
  let d = `M${raw[0].x},${raw[0].y}`;
  for (let i = 1; i < raw.length - 1; i++) {
    const mx = (raw[i].x + raw[i + 1].x) / 2;
    const my = (raw[i].y + raw[i + 1].y) / 2;
    d += ` Q${raw[i].x},${raw[i].y} ${mx},${my}`;
  }
  const last = raw[raw.length - 1];
  return `${d} L${last.x},${last.y}`;
}

/** 手畫的封閉線 → 直角多邊形(頂點都在格線上)。範圍太小時至少給一格。 */
export function strokeToZone(stroke: Pt[], grid: number): Pt[] {
  if (stroke.length < 3) return [];
  // 先每 6px 取一點(稀疏或密集的筆畫一視同仁),再抹平約 ±18px 內的抖動
  const raw = smoothLoop(resample(stroke, 6), 3);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of raw) {
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
  }
  // 外圍多留一圈空格,描輪廓時邊界一定是空的
  const i0 = Math.floor(minX / grid) - 1, j0 = Math.floor(minY / grid) - 1;
  const W = Math.ceil(maxX / grid) - i0 + 2, H = Math.ceil(maxY / grid) - j0 + 2;
  const g: Grid = { W, H, x0: i0 * grid, y0: j0 * grid };
  const cells = new Uint8Array(W * H);
  // 每格取 4×4 個點,三成以上落在手畫範圍內就算圈內(寧可多包一點,不切掉角落)
  const S = 4;
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      let hit = 0;
      for (let sj = 0; sj < S; sj++) {
        for (let si = 0; si < S; si++) {
          if (inside(g.x0 + (i + (si + 0.5) / S) * grid, g.y0 + (j + (sj + 0.5) / S) * grid, raw)) hit += 1;
        }
      }
      if (hit >= S * S * COVER) cells[j * W + i] = 1;
    }
  }
  if (!cells.some((v) => v)) {
    // 圈得比一格還小:給包住重心的那一格
    const cx = raw.reduce((s, p) => s + p.x, 0) / raw.length;
    const cy = raw.reduce((s, p) => s + p.y, 0) / raw.length;
    cells[(Math.floor(cy / grid) - j0) * W + (Math.floor(cx / grid) - i0)] = 1;
  }
  const region = largestPiece(cells, W, H);
  fillHoles(region, W, H);
  fillBoxCorners(region, W, H);
  fixDiagonals(region, W, H);
  return traceOutline(region, g, grid);
}

/** 沿筆畫每隔 step 取一點(頭尾相連) */
function resample(pts: Pt[], step: number): Pt[] {
  const out: Pt[] = [pts[0]];
  const loop = [...pts, pts[0]];
  let carry = 0;
  for (let i = 1; i < loop.length; i++) {
    const a = loop[i - 1], b = loop[i];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    let t = step - carry;
    while (t <= len) {
      out.push({ x: a.x + ((b.x - a.x) * t) / len, y: a.y + ((b.y - a.y) * t) / len });
      t += step;
    }
    carry = len - (t - step);
  }
  return out;
}

/** 把手抖抹平:每點換成前後各 k 點的平均(頭尾相連當一圈) */
function smoothLoop(pts: Pt[], k: number): Pt[] {
  const n = pts.length;
  if (n < 2 * k + 1) return pts;
  return pts.map((_, i) => {
    let x = 0, y = 0;
    for (let d = -k; d <= k; d++) {
      const p = pts[(i + d + n) % n];
      x += p.x; y += p.y;
    }
    return { x: x / (2 * k + 1), y: y / (2 * k + 1) };
  });
}

const NB = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

function largestPiece(cells: Uint8Array, W: number, H: number): Uint8Array {
  const label = new Int32Array(W * H);
  let best = 0, bestSize = 0, id = 0;
  for (let k = 0; k < W * H; k++) {
    if (!cells[k] || label[k]) continue;
    id += 1;
    let size = 0;
    const stack = [k];
    label[k] = id;
    while (stack.length) {
      const c = stack.pop()!;
      size += 1;
      const ci = c % W, cj = (c - ci) / W;
      for (const [dx, dy] of NB) {
        const ni = ci + dx, nj = cj + dy;
        if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
        const n = nj * W + ni;
        if (cells[n] && !label[n]) { label[n] = id; stack.push(n); }
      }
    }
    if (size > bestSize) { bestSize = size; best = id; }
  }
  const out = new Uint8Array(W * H);
  for (let k = 0; k < W * H; k++) if (label[k] === best) out[k] = 1;
  return out;
}

/** 從外框灌水,灌不到的空格就是洞 → 補起來 */
function fillHoles(region: Uint8Array, W: number, H: number) {
  const seen = new Uint8Array(W * H);
  const stack: number[] = [];
  for (let i = 0; i < W; i++) for (const j of [0, H - 1]) stack.push(j * W + i);
  for (let j = 0; j < H; j++) for (const i of [0, W - 1]) stack.push(j * W + i);
  while (stack.length) {
    const c = stack.pop()!;
    if (seen[c] || region[c]) continue;
    seen[c] = 1;
    const ci = c % W, cj = (c - ci) / W;
    for (const [dx, dy] of NB) {
      const ni = ci + dx, nj = cj + dy;
      if (ni >= 0 && nj >= 0 && ni < W && nj < H) stack.push(nj * W + ni);
    }
  }
  for (let k = 0; k < W * H; k++) if (!region[k] && !seen[k]) region[k] = 1;
}

/**
 * 手畫的圓,四個外角常常只被圈到一點點,整理後會變十字形。
 * 外框四個角那一格若空著、而它往內的兩個鄰格都在圈內 → 補上,看起來像圓角方框。
 * (只補外框的角;L 形等刻意畫的內凹不會被補平)
 */
function fillBoxCorners(region: Uint8Array, W: number, H: number) {
  let i0 = W, i1 = -1, j0 = H, j1 = -1;
  for (let k = 0; k < W * H; k++) {
    if (!region[k]) continue;
    const i = k % W, j = (k - i) / W;
    i0 = Math.min(i0, i); i1 = Math.max(i1, i); j0 = Math.min(j0, j); j1 = Math.max(j1, j);
  }
  if (i1 - i0 < 2 || j1 - j0 < 2) return;
  const at = (i: number, j: number) => region[j * W + i];
  for (const [ci, cj, di, dj] of [[i0, j0, 1, 1], [i1, j0, -1, 1], [i0, j1, 1, -1], [i1, j1, -1, -1]]) {
    if (!at(ci, cj) && at(ci + di, cj) && at(ci, cj + dj)) region[cj * W + ci] = 1;
  }
}

/** 兩格只靠一個角相接會讓輪廓打結 → 把旁邊一格補滿 */
function fixDiagonals(region: Uint8Array, W: number, H: number) {
  for (let changed = true; changed; ) {
    changed = false;
    for (let j = 0; j < H - 1; j++) {
      for (let i = 0; i < W - 1; i++) {
        const a = region[j * W + i], b = region[j * W + i + 1];
        const c = region[(j + 1) * W + i], d = region[(j + 1) * W + i + 1];
        if (a && d && !b && !c) { region[j * W + i + 1] = 1; changed = true; }
        else if (b && c && !a && !d) { region[j * W + i] = 1; changed = true; }
      }
    }
  }
}
