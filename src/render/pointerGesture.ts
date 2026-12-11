/**
 * One slop for camera pan and floor taps. Travel past this commits to pan;
 * travel within it stays a tap. The renderer and the tap tracker both use it.
 */

export const POINTER_GESTURE_PX = 10;

export interface PointerDrag {
  originX: number;
  originY: number;
  x: number;
  y: number;
  panning: boolean;
}

export function createPointerDrag(x: number, y: number): PointerDrag {
  return { originX: x, originY: y, x, y, panning: false };
}

/**
 * Samples one pointer. Movement within `POINTER_GESTURE_PX` of the origin
 * does not pan. The first sample past it, and every sample after, pans by
 * the distance since the previous sample.
 */
export function advancePointerDrag(drag: PointerDrag, x: number, y: number): { drag: PointerDrag; dx: number; dy: number } {
  const traveled = Math.hypot(x - drag.originX, y - drag.originY);
  const panning = drag.panning || traveled > POINTER_GESTURE_PX;
  const dx = panning ? x - drag.x : 0;
  const dy = panning ? y - drag.y : 0;
  return { drag: { ...drag, x, y, panning }, dx, dy };
}
