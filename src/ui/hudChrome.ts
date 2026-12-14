/**
 * How far the HUD covers the canvas, in pixels, so the iso camera can fit
 * the floor into the gap. Pure: pass measured boxes, no DOM.
 */

export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ViewChrome {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const GAP = 12;
/** Shorter than this, a panel is a collapsed bar and only eats the bottom. */
const SIDE_PANEL_MIN_HEIGHT = 160;

export function hudChromeInsets(
  root: Box,
  parts: { topbar?: Box | null; dock?: Box | null; prepare?: Box | null; inspect?: Box | null },
): ViewChrome {
  const top = parts.topbar ? Math.max(0, parts.topbar.bottom - root.top) : 0;
  let bottom = parts.dock ? Math.max(0, root.bottom - parts.dock.top) : 0;
  let left = 0;
  let right = 0;

  const place = (box: Box | null | undefined, edge: 'left' | 'right') => {
    if (!box || box.width < 2 || box.height < 2) return;
    const fullWidth = box.width > root.width * 0.6;
    if (!fullWidth && box.height >= SIDE_PANEL_MIN_HEIGHT) {
      if (edge === 'left') left = Math.max(left, box.right - root.left);
      else right = Math.max(right, root.right - box.left);
      return;
    }
    bottom = Math.max(bottom, root.bottom - box.top);
  };

  place(parts.prepare, 'left');
  place(parts.inspect, 'right');

  return {
    left: left > 0 ? left + GAP : 0,
    right: right > 0 ? right + GAP : 0,
    top: top > 0 ? top + GAP : 0,
    bottom: bottom > 0 ? bottom + GAP : 0,
  };
}
