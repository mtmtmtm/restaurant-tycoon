/**
 * Empire-level state: cash and reputation are shared across restaurants; only
 * the active restaurant runs a service day. Pure data, no DOM/render imports.
 */

import type { GridState } from '../sim/grid';
import type { PlacedObject } from '../sim/layout';
import type { Inventory, StationState, TableState } from '../sim/service';
import type { EntityId, EntityMap, StaffMember } from '../sim/types';

/** Per-site state. Layout, staff and stats are added by later tasks. */
export interface RestaurantState {
  id: EntityId;
  name: string;
  /** Physical floor, once a layout has been installed. */
  grid?: GridState;
  /** Ingredients and plates; never negative. */
  inventory: Inventory;
  /** Service registry of tables (Task 8 builds it from the layout). */
  tables: EntityMap<TableState>;
  /** Service registry of kitchen/cleaning stations. */
  stations: EntityMap<StationState>;
  /** Placed furniture (layout editor). Tables and stations link to the registries above. */
  objects: EntityMap<PlacedObject>;
  /**
   * Staff of an inactive site, standing on this site's grid (their tiles are
   * reserved there). The active site's staff live in the sim's `staff` map
   * instead, so the active restaurant never has this field.
   */
  parkedStaff?: EntityMap<StaffMember>;
}

export interface EmpireState {
  /** May go negative down to BALANCE.debtBailoutFloor (enforced in economy). */
  cash: number;
  sharedReputation: number;
  /** Current level, recomputed from reputation at each summary (can drop). */
  restaurantLevel: number;
  /**
   * Highest level ever reached (never drops). Unlock gates use this. Optional
   * so earlier saves load: missing → max(restaurantLevel, starting level).
   */
  highestRestaurantLevel?: number;
  restaurants: EntityMap<RestaurantState>;
  activeRestaurantId: EntityId;
}
