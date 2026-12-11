/**
 * Distinguishes a tap (select / place) from a drag (pan) or a pinch (zoom).
 * The renderer applies pan and pinch with the same `POINTER_GESTURE_PX`.
 * Once travel passes that slop, the release is pan-only.
 */

import { POINTER_GESTURE_PX } from '../render/pointerGesture';

interface Point {
  x: number;
  y: number;
}

export interface TapPoint {
  x: number;
  y: number;
}

export function createTapTracker(slopPx = POINTER_GESTURE_PX) {
  const downs = new Map<number, Point>();
  let gesturePointers = 0;
  let gestureMoved = false;

  const resetIfIdle = () => {
    if (downs.size > 0) return;
    gesturePointers = 0;
    gestureMoved = false;
  };

  return {
    pointerDown(id: number, x: number, y: number) {
      downs.set(id, { x, y });
      gesturePointers = Math.max(gesturePointers, downs.size);
    },
    pointerMove(id: number, x: number, y: number) {
      const start = downs.get(id);
      if (!start) return;
      if (Math.hypot(x - start.x, y - start.y) > slopPx) gestureMoved = true;
    },
    /** Tap point when this pointer-up finishes a one-finger tap; otherwise null. */
    pointerUp(id: number, x: number, y: number): TapPoint | null {
      const start = downs.get(id);
      downs.delete(id);
      if (!start) {
        resetIfIdle();
        return null;
      }
      const moved = Math.hypot(x - start.x, y - start.y) > slopPx;
      const tap = gesturePointers <= 1 && !gestureMoved && !moved && downs.size === 0;
      resetIfIdle();
      return tap ? { x, y } : null;
    },
    pointerCancel(id: number) {
      if (!downs.has(id)) return;
      downs.delete(id);
      gestureMoved = true;
      resetIfIdle();
    },
  };
}
