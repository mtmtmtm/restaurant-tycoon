/**
 * Commands are the only way UI mutates the sim. Expanded in later tasks.
 */

import type { ObjectKind } from '../config/catalog';
import type { RoleId } from '../config/recipes';
import type { Tile } from './types';

/** Quarter turns clockwise (same as `Rotation` in layout.ts). */
export type CommandRotation = 0 | 1 | 2 | 3;

/** Prep-only floor and staff edits (`src/editor/layoutCommands.ts`). */
export type LayoutCommand =
  | { type: 'place_object'; kind: ObjectKind; origin: Tile; rotation?: CommandRotation }
  | { type: 'move_object'; objectId: string; origin: Tile; rotation?: CommandRotation }
  | { type: 'rotate_object'; objectId: string }
  | { type: 'remove_object'; objectId: string }
  | { type: 'hire_staff'; role: RoleId }
  | { type: 'fire_staff'; staffId: string };

export type SimCommand =
  | { type: 'noop' }
  | { type: 'reassign_staff'; staffId: string; taskId: string }
  | { type: 'set_task_priority'; taskId: string; priority: number }
  | LayoutCommand
  /** Validates the layout, then moves prep → service. */
  | { type: 'open_day' };

/**
 * `objectId` / `staffId` are set by `place_object` / `hire_staff`. A failed
 * `open_day` lists every validation problem in `reasons` (joined in `reason`).
 */
export type CommandResult =
  | { ok: true; objectId?: string; staffId?: string }
  | { ok: false; reason: string; reasons?: string[] };
