/**
 * Central balance constants. Every tunable number lives here so playtest
 * retuning never touches sim logic. Values marked "spec" come from the design
 * spec; values marked "pin" are plan-chosen defaults until playtest.
 *
 * Pure data: no DOM, render, or UI imports (sim depends on this module).
 */

export const TICK_HZ = 20;

export interface LevelBand {
  readonly level: number;
  /** Inclusive minimum reputation for this level. */
  readonly minReputation: number;
  /** Inclusive maximum reputation for this level. */
  readonly maxReputation: number;
}

export const BALANCE = {
  // --- Simulation clock -----------------------------------------------------
  /** spec: fixed sim rate (Hz). */
  tickHz: TICK_HZ,
  /** spec: allowed speed multipliers (ticks per frame scale). */
  speeds: [1, 2, 4] as const,
  /** pin: cap on sim ticks executed per render frame (prevents spiral of death). */
  maxTicksPerFrame: 16,

  // --- Starting state -------------------------------------------------------
  /** spec */
  startingCash: 1000,
  /** spec: reputation out of 100. */
  startingReputation: 50,
  /** spec */
  startingLevel: 1,
  /** spec: clean plates in stock at new game. */
  startingPlates: 20,
  /** spec: ingredient portions in stock at new game. */
  startingIngredientPortions: 20,

  // --- Dish economy ---------------------------------------------------------
  /** spec: cost to buy one ingredient portion. */
  dishBuyPrice: 2,
  /** spec: price the guest pays per dish. */
  dishSellPrice: 12,

  // --- Wages (charged once per day, end of day) -----------------------------
  /** spec */
  wages: {
    chef: 25,
    waiter: 20,
    cleaner: 15,
    /** deferred role; not hireable in MVP. */
    cashier: 20,
  },

  // --- Guests ---------------------------------------------------------------
  /** spec: patience from arrival until food served, in sim seconds. */
  patienceSeconds: 90,
  /** spec: time to eat once served, in sim seconds. */
  eatSeconds: 10,
  /** spec: party size range. */
  partySizeMin: 1,
  partySizeMax: 4,
  /**
   * pin: satisfaction curve. Food served within `satisfactionFullSeconds` of
   * arrival scores 1; it falls linearly to 0 at `patienceSeconds`.
   */
  satisfactionFullSeconds: 30,
  /**
   * pin (P2 polish): satisfaction pays. On a successful pay the party tips
   * `round(dish revenue × tipFractionAtFullSatisfaction × satisfaction)`, so a
   * fast table leaves up to 25% on top and a slow one close to nothing.
   */
  tipFractionAtFullSatisfaction: 0.25,
  /**
   * pin (P2 polish): reputation by satisfaction on a successful pay. Below
   * `satisfactionRepFloor` the party pays but earns no reputation (served,
   * not pleased); at or above `satisfactionDelightThreshold` it adds
   * `repBonusDelighted` once on top of `repOnSuccess` per served guest.
   */
  satisfactionRepFloor: 0.25,
  satisfactionDelightThreshold: 0.9,
  repBonusDelighted: 1,

  // --- Service work timers (sim seconds at 1×; pin until playtest) ----------
  /** Movement is Task 7: until then each job is a fixed timer at its station. */
  serviceSeconds: {
    seatParty: 1,
    takeOrder: 2,
    deliver: 1,
    clearTable: 2,
    washDishes: 3,
  },

  // --- Reputation & levels --------------------------------------------------
  /** spec: reputation change on successful serve + pay. */
  repOnSuccess: 1,
  /** spec: reputation change when a party leaves from impatience. */
  repOnImpatientLeave: -2,
  reputationMin: 0,
  reputationMax: 100,
  /** spec: level bands by reputation (1: 0–59, 2: 60–79, 3: 80–100). */
  levelBands: [
    { level: 1, minReputation: 0, maxReputation: 59 },
    { level: 2, minReputation: 60, maxReputation: 79 },
    { level: 3, minReputation: 80, maxReputation: 100 },
  ] as const satisfies readonly LevelBand[],
  levelProgression: [
    // P2 polish: level 1 allows 4 so the starter trio can hire on day 1.
    { maxStaff: 4, width: 12, height: 11 },
    { maxStaff: 5, width: 14, height: 12 },
    { maxStaff: 8, width: 16, height: 13 },
  ],

  // --- Grid & movement ------------------------------------------------------
  /** pin: max actors (staff + guests) per walkable tile. */
  tileCapacity: 2,
  /** pin: ticks a blocked agent waits before replanning its path. */
  repathEveryTicks: TICK_HZ, // 1 s
  /** pin: ticks before a stuck task is cancelled/requeued by the watchdog. */
  stuckTaskTimeoutTicks: TICK_HZ * 15, // 15 s

  // --- Debt -----------------------------------------------------------------
  /** pin: spending that would take cash below this floor fails closed. */
  debtBailoutFloor: -200,

  // --- Schedule & demand ----------------------------------------------------
  /** pin: default open window, in sim seconds at 1×. */
  defaultOpenWindowSeconds: 300,
  /** pin: forecast guests per day at the reference reputation. */
  forecastGuestsAtReferenceRep: 12,
  /** pin: reference reputation for the forecast above. */
  forecastReferenceReputation: 50,
  /**
   * pin: demand curve. Guests scale linearly from `forecastFactorAtRep0` (rep 0)
   * to `forecastFactorAtRep100` (rep 100), normalised so the reference
   * reputation gives exactly `forecastGuestsAtReferenceRep` over the default
   * window. A longer or shorter window scales the forecast proportionally.
   */
  forecastFactorAtRep0: 0.5,
  forecastFactorAtRep100: 1.5,
  /**
   * pin (P2 polish): the first party arrives within this many sim seconds of
   * the doors opening (still inside its slice), so 1× does not open on an
   * empty room for up to a minute.
   */
  firstArrivalMaxSeconds: 8,
  /** pin: longest open window the player may set, in sim seconds. */
  maxOpenWindowSeconds: 900,
  /**
   * pin: closing ends once guests are gone and staff work is done, or after
   * this many sim seconds of closing, whichever is first (remaining staff
   * work is then abandoned; dirty tables and plates carry to the next day).
   */
  closingMaxSeconds: 180,
  /** pin: most ingredient portions one `buy_ingredients` command may buy. */
  maxIngredientPurchase: 500,

  // --- Furniture resale -----------------------------------------------------
  /**
   * pin (P2 polish): removing furniture in prep refunds its catalog cost in
   * full up to what was spent on furniture since this prep began (undoing a
   * same-day purchase is free), and `removeResaleFraction` of the rest
   * (selling starter or earlier-day furniture returns half).
   */
  removeResaleFraction: 0.5,

  // --- Equipment ------------------------------------------------------------
  /** pin: full condition of a station. 0 = broken (unusable until repaired). */
  equipmentConditionMax: 100,
  /**
   * pin: slowest a usable station works. Station-backed work runs at
   * max(this, minCondition / equipmentConditionMax) of normal speed.
   */
  equipmentMinSpeedFactor: 0.25,

  // --- Empire / campaign ----------------------------------------------------
  secondLocation: {
    /** pin */
    minRestaurantLevel: 3,
    /** pin */
    minSharedReputation: 80,
    /** pin */
    cost: 500,
  },
  /** pin: campaign is won on reaching this restaurant level. */
  campaignWinLevel: 3,

  // --- Persistence ----------------------------------------------------------
  /** pin: autosave cadence during service. */
  autosaveEveryTicks: TICK_HZ * 10, // 10 s
} as const;

export type Balance = typeof BALANCE;

/** Convert sim seconds to whole ticks at the fixed rate. */
export function secondsToTicks(seconds: number): number {
  return Math.round(seconds * BALANCE.tickHz);
}
