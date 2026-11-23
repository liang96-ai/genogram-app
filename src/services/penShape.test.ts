import { describe, expect, it } from 'vitest';
import { appendStrokePoint, isClosedStroke, strokePreviewPath, strokeToZone } from './penShape';

const G = 60;
/** 手抖的圓:半徑 r,每點加 ±jitter 的雜訊(固定種子) */
function shakyCircle(cx: number, cy: number, r: number, jitter: number, n = 80) {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = (i / n) * Math.PI * 2;
    return { x: cx + Math.cos(t) * r + rnd() * jitter, y: cy + Math.sin(t) * r + rnd() * jitter };
  });
}
const rightAngled = (pts: { x: number; y: number }[]) =>
  pts.every((p, i) => {
    const q = pts[(i + 1) % pts.length];
    return p.x === q.x || p.y === q.y;
  });

describe('strokeToZone:手畫的線 → 直角圈', () => {
  it('頂點都在 60px 格線上、每條邊都是水平或垂直', () => {
    const z = strokeToZone(shakyCircle(300, 300, 200, 0), G);
    expect(z.length).toBeGreaterThanOrEqual(4);
    expect(z.every((p) => p.x % G === 0 && p.y % G === 0)).toBe(true);
    expect(rightAngled(z)).toBe(true);
  });
  it('手抖得很厲害(每點 ±15px)也頂多是圓角八邊形,不會變鋸齒', () => {
    const shaky = strokeToZone(shakyCircle(300, 300, 200, 15), G);
    expect(shaky.length).toBeLessThanOrEqual(12);
    expect(rightAngled(shaky)).toBe(true);
  });
  it('畫一個方框 → 4 個頂點', () => {
    const box = [
      { x: 65, y: 62 }, { x: 300, y: 58 }, { x: 302, y: 241 }, { x: 61, y: 239 }, { x: 64, y: 70 },
    ];
    const z = strokeToZone(box, G);
    expect(z).toHaveLength(4);
  });
  it('手畫一個圓 → 圓角方框(4 個頂點),不會變十字形', () => {
    const z = strokeToZone(shakyCircle(300, 300, 130, 8), G);
    expect(z).toHaveLength(4);
  });
  it('刻意畫的 L 形保留內凹', () => {
    const L = [
      { x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 240 }, { x: 360, y: 240 },
      { x: 360, y: 360 }, { x: 0, y: 360 }, { x: 0, y: 10 },
    ];
    expect(strokeToZone(L, G)).toHaveLength(6);
  });
  it('圈得比一格還小 → 至少給一格', () => {
    const tiny = shakyCircle(100, 100, 10, 0, 12);
    const z = strokeToZone(tiny, G);
    expect(z).toHaveLength(4);
  });
  it('8 字形(兩圈只碰一個角)也不會打結', () => {
    const a = shakyCircle(150, 150, 80, 0, 30);
    const b = shakyCircle(310, 310, 80, 0, 30);
    const z = strokeToZone([...a, ...b], G);
    expect(z.length).toBeGreaterThanOrEqual(4);
    expect(rightAngled(z)).toBe(true);
  });
});

describe('畫的過程', () => {
  it('頭尾 3 格內算封閉', () => {
    expect(isClosedStroke([{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 100, y: 140 }], G)).toBe(true);
    expect(isClosedStroke([{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 300 }], G)).toBe(false);
  });
  it('太近的點不加', () => {
    const a = [{ x: 0, y: 0 }];
    expect(appendStrokePoint(a, { x: 1, y: 1 }, 4)).toBe(a);
    expect(appendStrokePoint(a, { x: 5, y: 0 }, 4)).toHaveLength(2);
  });
  it('預覽線是平滑曲線', () => {
    expect(strokePreviewPath([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }])).toContain('Q');
  });
});
