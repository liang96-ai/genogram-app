import { describe, expect, it } from 'vitest';
import { wheelPanDelta, zoomAtPoint } from './viewMath';

/** 螢幕座標 → 圖面座標 */
const toSvg = (pan: { x: number; y: number }, zoom: number, sx: number, sy: number) => ({
  x: (sx - pan.x) / zoom,
  y: (sy - pan.y) / zoom,
});

describe('以錨點縮放', () => {
  it('縮放到 100%:畫面中心那一點縮放後仍在畫面中心(pan 不歸零)', () => {
    const pan = { x: -340, y: 125 };
    const zoom = 0.55;
    const center = { x: 640, y: 360 };
    const before = toSvg(pan, zoom, center.x, center.y);
    const next = zoomAtPoint(pan, zoom, 1, center.x, center.y);
    const after = toSvg(next, 1, center.x, center.y);
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
    expect(next).not.toEqual({ x: 0, y: 0 });
  });

  it('倍率不變 → pan 不變;以原點為錨 → pan 等比縮放', () => {
    expect(zoomAtPoint({ x: 10, y: 20 }, 1.5, 1.5, 300, 200)).toEqual({ x: 10, y: 20 });
    expect(zoomAtPoint({ x: 100, y: 50 }, 1, 2, 0, 0)).toEqual({ x: 200, y: 100 });
  });
});

describe('滾輪換算平移量', () => {
  const ev = (deltaX: number, deltaY: number, deltaMode = 0, shiftKey = false) => ({
    deltaX,
    deltaY,
    deltaMode,
    shiftKey,
  });
  it('像素模式原樣;行模式 ×16;頁模式 × 畫布高', () => {
    expect(wheelPanDelta(ev(3, 40), 800)).toEqual({ dx: 3, dy: 40 });
    expect(wheelPanDelta(ev(0, 3, 1), 800)).toEqual({ dx: 0, dy: 48 });
    expect(wheelPanDelta(ev(0, 1, 2), 800)).toEqual({ dx: 0, dy: 800 });
  });
  it('Shift + 直向滾輪(瀏覽器沒轉成水平)→ 水平捲動;已有 deltaX 就不動', () => {
    expect(wheelPanDelta(ev(0, 40, 0, true), 800)).toEqual({ dx: 40, dy: 0 });
    expect(wheelPanDelta(ev(25, 0, 0, true), 800)).toEqual({ dx: 25, dy: 0 });
  });
});
