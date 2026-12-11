/**
 * Empire-level state: cash and reputation are shared across restaurants; only
 * the active restaurant runs a service day. Pure data, no DOM/render imports.
 */

import type { EntityId, EntityMap } from '../sim/types';

/** Per-site state. Layout, staff, inventory and stats are added by later tasks. */
export interface RestaurantState {
  id: EntityId;
  name: string;
}

export interface EmpireState {
  /** May go negative down to BALANCE.debtBailoutFloor (enforced in economy). */
  cash: number;
  sharedReputation: number;
  restaurantLevel: number;
  restaurants: EntityMap<RestaurantState>;
  activeRestaurantId: EntityId;
}
