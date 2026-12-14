/**
 * Placeable object catalog + art palette constants.
 * Pure data: no DOM, render, or UI imports.
 */

/** Sea Glass Canteen palette (from art-style-samples-codex-chibi.html). */
export const SEA_GLASS = {
  ground: '#dfefec',
  grain: '#d5e8e4',
  haze: '#cfdfda',
  line: '#3d5555',
  /** Cream dining floor. */
  floor: ['#e8ddc7', '#eee4d1', '#e8dfcd'],
  /** Sea-glass kitchen tiles. */
  kitchen: ['#9dbfba', '#aecbc3'],
  seam: '#c5b9a5',
  fleck: '#f5ecd9',
  /** Airy walls. */
  wall: ['#e9e6d1', '#d3dbc7', '#94aea4'],
  frame: '#658b83',
  sky: '#b3d7d6',
  view: '#87adaa',
  sun: '#faf0c9',
  wood: ['#deb99a', '#b98571', '#99665f'],
  metal: ['#cdd8c8', '#6f9e95', '#4f7975'],
  /** Coral seats / fabric. */
  fabric: ['#ebac9d', '#b77268', '#8c5958'],
  leaf: ['#5f9174', '#9dba82'],
  cream: '#fff7de',
  guest: '#a34753',
  apron: '#2c6168',
  highlight: '#f0d6b0',
} as const;

/** P · Service Uniform (art-style-samples-codex-chibi option P). */
export const SERVICE_UNIFORM = {
  vest: '#273f4e',
  sleeves: '#fff7e4',
  sleeveShade: '#bbceca',
  bowTie: '#cf6f68',
  trousers: '#394450',
  shoes: '#7a7775',
  skin: '#d79c72',
  skinShade: '#b57458',
  hair: '#4c3838',
  hairLight: '#805748',
  guestSweater: '#a05266',
  guestSweaterShade: '#783d53',
  patienceBar: '#e0a23a',
} as const;

export type ObjectKind =
  | 'entrance'
  | 'table_small'
  | 'table'
  | 'chair'
  | 'fridge'
  | 'prep'
  | 'cooker'
  | 'pass'
  | 'dishwasher'
  | 'bin'
  | 'decor'
  | 'cashier_counter'
  | 'sushi_belt';

/** Objects that act as a stage in a work pipeline (leased while used). */
export type StationKind = 'fridge' | 'prep' | 'cooker' | 'pass' | 'dishwasher' | 'bin';

export type ZoneKind = 'dining' | 'kitchen' | 'cleaning';

export interface TileOffset {
  readonly dx: number;
  readonly dy: number;
}

export interface ObjectDef {
  readonly kind: ObjectKind;
  readonly name: string;
  /** Size in tiles at rotation 0 (w along x, h along y). */
  readonly footprint: { readonly w: number; readonly h: number };
  /**
   * Walkable tiles (relative to the object's origin at rotation 0) from which
   * an agent uses this object. Rotated with the object.
   */
  readonly interactionTiles: readonly TileOffset[];
  readonly cost: number;
  /** Zones this object may be placed in. */
  readonly zones: readonly ZoneKind[];
  /** Whether the footprint blocks pathing. */
  readonly blocksPath: boolean;
  /** Tables: max seated guests. Chairs: 1. Others: 0. */
  readonly seatCount: number;
  /** Concurrent exclusive use slots (e.g. pass holds several plated dishes). */
  readonly slots: number;
  /** Wear per use (condition 0–100). 0 = does not wear. */
  readonly wearPerUse: number;
  /** Cost to repair from broken back to full condition. */
  readonly repairCost: number;
  /** Station role in work pipelines, if any. */
  readonly station?: StationKind;
  /** false = catalog hook only; not placeable in MVP. */
  readonly enabled: boolean;
  /** Box-placeholder colour until sprites exist. */
  readonly color: string;
}

const FRONT: readonly TileOffset[] = [{ dx: 0, dy: 1 }];

export const CATALOG: Readonly<Record<ObjectKind, ObjectDef>> = {
  entrance: {
    kind: 'entrance', name: 'Entrance & Queue', footprint: { w: 1, h: 1 },
    interactionTiles: [{ dx: 0, dy: 0 }], cost: 0, zones: ['dining'], blocksPath: false,
    seatCount: 0, slots: 0, wearPerUse: 0, repairCost: 0, enabled: true, color: SEA_GLASS.frame,
  },
  table_small: {
    kind: 'table_small', name: 'Table (2 seats)', footprint: { w: 1, h: 1 },
    interactionTiles: [{ dx: -1, dy: 0 }, { dx: 1, dy: 0 }], cost: 60, zones: ['dining'], blocksPath: true,
    seatCount: 2, slots: 0, wearPerUse: 0, repairCost: 0, enabled: true, color: SEA_GLASS.wood[0],
  },
  table: {
    kind: 'table', name: 'Table (4 seats)', footprint: { w: 2, h: 1 },
    interactionTiles: [{ dx: 0, dy: -1 }, { dx: 1, dy: -1 }, { dx: 0, dy: 1 }, { dx: 1, dy: 1 }],
    cost: 100, zones: ['dining'], blocksPath: true,
    seatCount: 4, slots: 0, wearPerUse: 0, repairCost: 0, enabled: true, color: SEA_GLASS.wood[0],
  },
  // Disabled (P2 polish): a placed chair never granted a seat, so it was a
  // $20 trap. Tables model their own seats; re-enable once chairs seat guests.
  chair: {
    kind: 'chair', name: 'Chair (coming soon)', footprint: { w: 1, h: 1 },
    interactionTiles: [{ dx: 0, dy: 0 }], cost: 20, zones: ['dining'], blocksPath: false,
    seatCount: 1, slots: 1, wearPerUse: 0, repairCost: 0, enabled: false, color: SEA_GLASS.fabric[0],
  },
  fridge: {
    kind: 'fridge', name: 'Fridge', footprint: { w: 1, h: 1 },
    interactionTiles: FRONT, cost: 200, zones: ['kitchen'], blocksPath: true,
    seatCount: 0, slots: 1, wearPerUse: 1, repairCost: 60, station: 'fridge', enabled: true,
    color: SEA_GLASS.metal[0],
  },
  prep: {
    kind: 'prep', name: 'Prep Table', footprint: { w: 1, h: 1 },
    interactionTiles: FRONT, cost: 120, zones: ['kitchen'], blocksPath: true,
    seatCount: 0, slots: 1, wearPerUse: 1, repairCost: 40, station: 'prep', enabled: true,
    color: SEA_GLASS.wood[1],
  },
  cooker: {
    kind: 'cooker', name: 'Cooker', footprint: { w: 1, h: 1 },
    interactionTiles: FRONT, cost: 250, zones: ['kitchen'], blocksPath: true,
    seatCount: 0, slots: 1, wearPerUse: 2, repairCost: 80, station: 'cooker', enabled: true,
    color: SEA_GLASS.metal[2],
  },
  pass: {
    kind: 'pass', name: 'Serving Counter', footprint: { w: 2, h: 1 },
    // Chef side (kitchen, dy -1) and waiter side (dining, dy +1).
    interactionTiles: [{ dx: 0, dy: -1 }, { dx: 1, dy: -1 }, { dx: 0, dy: 1 }, { dx: 1, dy: 1 }],
    cost: 150, zones: ['kitchen', 'dining'], blocksPath: true,
    seatCount: 0, slots: 4, wearPerUse: 0, repairCost: 0, station: 'pass', enabled: true,
    color: SEA_GLASS.metal[1],
  },
  dishwasher: {
    kind: 'dishwasher', name: 'Dishwasher', footprint: { w: 1, h: 1 },
    interactionTiles: FRONT, cost: 180, zones: ['cleaning', 'kitchen'], blocksPath: true,
    seatCount: 0, slots: 1, wearPerUse: 1, repairCost: 50, station: 'dishwasher', enabled: true,
    color: SEA_GLASS.metal[1],
  },
  bin: {
    kind: 'bin', name: 'Waste Bin', footprint: { w: 1, h: 1 },
    interactionTiles: FRONT, cost: 30, zones: ['cleaning', 'kitchen'], blocksPath: true,
    seatCount: 0, slots: 1, wearPerUse: 0, repairCost: 0, station: 'bin', enabled: true,
    color: SEA_GLASS.wall[2],
  },
  decor: {
    kind: 'decor', name: 'Potted Plant', footprint: { w: 1, h: 1 },
    interactionTiles: [], cost: 25, zones: ['dining', 'kitchen', 'cleaning'], blocksPath: true,
    seatCount: 0, slots: 0, wearPerUse: 0, repairCost: 0, enabled: true, color: SEA_GLASS.leaf[0],
  },
  cashier_counter: {
    kind: 'cashier_counter', name: 'Cashier Counter (coming soon)', footprint: { w: 2, h: 1 },
    interactionTiles: [{ dx: 0, dy: 1 }], cost: 200, zones: ['dining'], blocksPath: true,
    seatCount: 0, slots: 1, wearPerUse: 0, repairCost: 0, enabled: false, color: SEA_GLASS.wood[2],
  },
  sushi_belt: {
    kind: 'sushi_belt', name: 'Sushi Belt (coming soon)', footprint: { w: 4, h: 1 },
    interactionTiles: [], cost: 800, zones: ['dining'], blocksPath: true,
    seatCount: 0, slots: 0, wearPerUse: 0, repairCost: 0, enabled: false, color: SEA_GLASS.fabric[1],
  },
};

/** Objects the player may place in MVP. */
export const PLACEABLE_KINDS: readonly ObjectKind[] = (Object.keys(CATALOG) as ObjectKind[]).filter(
  (k) => CATALOG[k].enabled,
);
