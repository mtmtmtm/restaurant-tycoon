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
  /** Prep: opening hours for the next day, in ticks after service starts. */
  | { type: 'set_schedule'; openTick: number; closeTick: number }
  /** Prep: buy ingredient portions at `dishBuyPrice` each (soft-debt rules). */
  | { type: 'buy_ingredients'; portions: number }
  /** Prep: restore a station (station id or its placed object id) to full condition. */
  | { type: 'repair_equipment'; targetId: string }
  /** Validates the layout, then moves prep → service. */
  | { type: 'open_day' }
  /** Service: close the doors now (no more arrivals; guests drain). */
  | { type: 'close_day' }
  /** Summary: acknowledge the report and start the next day's prep. */
  | { type: 'next_day' }
  /**
   * Prep: buy the second location (BALANCE.secondLocation gates and cost,
   * soft-debt rules). Appends a starter restaurant; the active site is unchanged.
   */
  | { type: 'unlock_restaurant' }
  /** Prep only: the site that runs the next day (staff on duty swap with it). */
  | { type: 'set_active_restaurant'; restaurantId: string };

/**
 * `objectId` / `staffId` / `restaurantId` are set by `place_object` /
 * `hire_staff` / `unlock_restaurant`. A failed `open_day` or
 * `unlock_restaurant` lists every problem in `reasons` (joined in `reason`).
 */
export type CommandResult =
  /** `refund`: cash returned by `remove_object`. */
  | { ok: true; objectId?: string; staffId?: string; restaurantId?: string; refund?: number }
  | { ok: false; reason: string; reasons?: string[] };
