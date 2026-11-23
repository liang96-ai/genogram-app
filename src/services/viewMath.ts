// 畫布檢視(平移／縮放)的純數學 —— 滾輪、捏合、工具列按鈕共用同一套換算
export type ViewPan = { x: number; y: number };

/** 縮放到 newZoom,並讓螢幕上的錨點 (sx, sy) 縮放前後指著圖面上同一個位置 */
export function zoomAtPoint(
  pan: ViewPan,
  zoom: number,
  newZoom: number,
  sx: number,
  sy: number,
): ViewPan {
  const svgX = (sx - pan.x) / zoom;
  const svgY = (sy - pan.y) / zoom;
  return { x: sx - svgX * newZoom, y: sy - svgY * newZoom };
}

/** 滾輪事件換算成平移量(像素)。
 *  deltaMode 1 = 以「行」計(約 16px)、2 = 以「頁」計(一個畫布高);
 *  按住 Shift 而瀏覽器沒有自己轉成水平時,把直向捲動當水平(Windows 滑鼠常見) */
export function wheelPanDelta(
  e: { deltaX: number; deltaY: number; deltaMode: number; shiftKey: boolean },
  pageHeight: number,
): { dx: number; dy: number } {
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? pageHeight : 1;
  let dx = e.deltaX * unit;
  let dy = e.deltaY * unit;
  if (e.shiftKey && dx === 0) {
    dx = dy;
    dy = 0;
  }
  return { dx, dy };
}
