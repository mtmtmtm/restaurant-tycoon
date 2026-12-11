/**
 * Empire-level state: cash and reputation are shared across restaurants; only
 * the active restaurant runs a service day. Pure data, no DOM/render imports.
 */

import type { GridState } from '../sim/grid';
import type { PlacedObject } from '../sim/layout';
import type { Inventory, StationState, TableState } from '../sim/service';
import type { EntityId, EntityMap } from '../sim/types';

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
}

export interface EmpireState {
  /** May go negative down to BALANCE.debtBailoutFloor (enforced in economy). */
  cash: number;
  sharedReputation: number;
  restaurantLevel: number;
  restaurants: EntityMap<RestaurantState>;
  activeRestaurantId: EntityId;
}
