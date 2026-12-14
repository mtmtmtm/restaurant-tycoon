/**
 * Economy: cash, soft debt, reputation, level, demand forecast, wages and the
 * end-of-day summary.
 *
 * Cash rules:
 * - Discretionary spends (furniture, ingredients, repairs) go through
 *   `trySpend`, which fails closed when the spend would leave cash below
 *   `DEBT_BAILOUT_FLOOR`. A refused spend changes nothing; there is no clamp.
 * - Mandatory charges (end-of-day wages) go through `chargeMandatory` and may
 *   push cash below the floor: the day always finishes. Below the floor every
 *   discretionary spend is refused until revenue brings cash back.
 * - Revenue is applied on pay (`recordSale`); wages once, at closing → summary.
 *
 * Pure: no DOM, render, or UI imports.
 */

import { BALANCE, secondsToTicks } from '../config/balance';
import type { RoleId } from '../config/recipes';
import type { EmpireState } from '../empire/types';
import type { EntityMap, StaffMember } from './types';

export const DEBT_BAILOUT_FLOOR: number = BALANCE.debtBailoutFloor;

function isAmount(amount: number): boolean {
  return typeof amount === 'number' && Number.isFinite(amount) && amount >= 0;
}

export function recordSale(empire: EmpireState, amount: number): void {
  if (!isAmount(amount)) throw new RangeError(`recordSale: bad amount ${amount}`);
  empire.cash += amount;
}

/**
 * Whether a discretionary spend of `amount` is allowed: amount is a finite,
 * non-negative number and `cash - amount >= DEBT_BAILOUT_FLOOR`. Anything
 * else (bad amount, non-finite cash) is refused.
 */
export function canSpend(empire: EmpireState, amount: number): boolean {
  if (!isAmount(amount) || !Number.isFinite(empire.cash)) return false;
  return !(empire.cash - amount < DEBT_BAILOUT_FLOOR);
}

/** Deducts `amount` if `canSpend`; otherwise changes nothing and returns false. */
export function trySpend(empire: EmpireState, amount: number): boolean {
  if (!canSpend(empire, amount)) return false;
  empire.cash -= amount;
  return true;
}

/** A charge the player cannot refuse (wages). May take cash below the floor. */
export function chargeMandatory(empire: EmpireState, amount: number): void {
  if (!isAmount(amount)) throw new RangeError(`chargeMandatory: bad amount ${amount}`);
  empire.cash -= amount;
}

/** Applies a reputation change, clamped to the configured 0–100 range. */
export function adjustReputation(empire: EmpireState, delta: number): void {
  if (!Number.isFinite(delta)) throw new RangeError(`adjustReputation: bad delta ${delta}`);
  empire.sharedReputation = clampReputation(empire.sharedReputation + delta);
}

export function clampReputation(rep: number): number {
  return Math.min(BALANCE.reputationMax, Math.max(BALANCE.reputationMin, rep));
}

/** Level band containing `rep` (clamped first). */
export function levelForReputation(rep: number): number {
  const r = clampReputation(rep);
  let level: number = BALANCE.levelBands[0].level;
  for (const band of BALANCE.levelBands) if (r >= band.minReputation) level = band.level;
  return level;
}

function demandFactor(rep: number): number {
  const lo = BALANCE.forecastFactorAtRep0;
  const hi = BALANCE.forecastFactorAtRep100;
  return lo + ((hi - lo) * clampReputation(rep)) / BALANCE.reputationMax;
}

/**
 * Guests expected over an open window of `windowTicks` at reputation `rep`:
 * `forecastGuestsAtReferenceRep` at the reference reputation over the default
 * window, scaled linearly by the demand curve and the window length.
 */
export function forecastGuests(rep: number, windowTicks: number = secondsToTicks(BALANCE.defaultOpenWindowSeconds)): number {
  if (!Number.isFinite(windowTicks) || windowTicks <= 0) return 0;
  const perDefaultWindow =
    (BALANCE.forecastGuestsAtReferenceRep * demandFactor(rep)) / demandFactor(BALANCE.forecastReferenceReputation);
  return Math.max(0, Math.round((perDefaultWindow * windowTicks) / secondsToTicks(BALANCE.defaultOpenWindowSeconds)));
}

export function wageFor(role: RoleId): number {
  return BALANCE.wages[role];
}

/** One day's wages for everyone on staff. */
export function dailyWages(staff: EntityMap<StaffMember>): number {
  let total = 0;
  for (const member of Object.values(staff)) total += wageFor(member.role);
  return total;
}

// --- Day ledger and summary ---------------------------------------------------

export type CostCategory = 'wages' | 'ingredients' | 'repairs' | 'furniture' | 'expansion';

export const COST_CATEGORIES: readonly CostCategory[] = ['wages', 'ingredients', 'repairs', 'furniture', 'expansion'];

/**
 * Money spent since this day's prep began (reset when the player moves from
 * summary to the next prep). Revenue is derived from the day's parties.
 */
export interface DayLedger {
  costs: Record<CostCategory, number>;
  /** Reputation when the doors opened (set by `open_day`). */
  reputationAtOpen: number;
  /** Level when the doors opened. */
  levelAtOpen: number;
  /**
   * Ids of furniture placed during this prep and still on the floor. Only
   * these refund in full on remove; anything else (starter or earlier-day
   * pieces) is resold at `removeResaleFraction`. Cleared with the ledger.
   */
  boughtThisPrep: string[];
}

export function createLedger(empire: EmpireState): DayLedger {
  return {
    costs: { wages: 0, ingredients: 0, repairs: 0, furniture: 0, expansion: 0 },
    reputationAtOpen: empire.sharedReputation,
    levelAtOpen: empire.restaurantLevel,
    boughtThisPrep: [],
  };
}

export interface LedgerHost {
  readonly empire: EmpireState;
  readonly ledger: DayLedger;
}

/** `trySpend` that also books the cost under `category` on success. */
export function spendFor(host: LedgerHost, amount: number, category: CostCategory): boolean {
  if (!trySpend(host.empire, amount)) return false;
  host.ledger.costs[category] += amount;
  return true;
}

/**
 * Refund for removing one piece that cost `cost`. A piece bought during this
 * prep refunds in full (undoing the purchase): `undone` is that amount, to be
 * taken off the ledger's furniture spend. Any other piece (starter or
 * earlier-day) is resold at `removeResaleFraction`, rounded down, and leaves
 * the ledger alone (`undone` 0). `total` is what goes back into cash.
 */
export function furnitureRefund(cost: number, boughtThisPrep: boolean): { total: number; undone: number } {
  if (!isAmount(cost)) return { total: 0, undone: 0 };
  if (boughtThisPrep) return { total: cost, undone: cost };
  return { total: Math.floor(cost * BALANCE.removeResaleFraction), undone: 0 };
}

export interface DaySummary {
  day: number;
  arrivedParties: number;
  arrivedGuests: number;
  /** Guests whose dish was served and paid for. */
  servedGuests: number;
  /** Guests in parties that left without paying. */
  lostGuests: number;
  /** Dish sales (sell price per served guest). */
  revenue: number;
  /** Satisfaction tips on top of `revenue` (0 in summaries from older saves). */
  tips: number;
  costs: Record<CostCategory, number>;
  totalCosts: number;
  /** revenue + tips − totalCosts. */
  profit: number;
  /** Served-guest-weighted mean satisfaction (0–1) of paying parties; null if none paid. */
  avgSatisfaction: number | null;
  reputationStart: number;
  reputationEnd: number;
  reputationDelta: number;
  levelStart: number;
  levelEnd: number;
  /** Cash after wages. */
  cashEnd: number;
  /** Cash is below the bailout floor: discretionary spending is blocked. */
  belowBailoutFloor: boolean;
}

/** Cost record as earlier saves wrote it: categories added later may be missing. */
export type LoadableCosts = Omit<Record<CostCategory, number>, 'expansion'> & { expansion?: number };

/** A ledger from an earlier save (see `LoadableCosts`); `boughtThisPrep` may be missing → []. */
export type LoadableDayLedger = Omit<DayLedger, 'costs' | 'boughtThisPrep'> & { costs: LoadableCosts; boughtThisPrep?: string[] };

/** A day summary from an earlier save (see `LoadableCosts`); `tips` may be missing → 0. */
export type LoadableDaySummary = Omit<DaySummary, 'costs' | 'tips'> & { costs: LoadableCosts; tips?: number };

/**
 * Fills every `COST_CATEGORIES` key missing from `costs` with 0 (categories
 * added after a save was written, such as `expansion`). Present values are
 * left alone for the caller to validate. No-op on a non-object or an array
 * (an array would drop the filled keys when serialized).
 */
export function normalizeCosts(costs: unknown): void {
  if (!isPlainRecord(costs)) return;
  const record = costs as Partial<Record<CostCategory, unknown>>;
  for (const c of COST_CATEGORIES) if (record[c] === undefined) record[c] = 0;
}

/** `normalizeCosts` on a ledger's (or summary's) `costs`. */
export function normalizeLedgerCosts(v: unknown): void {
  if (typeof v !== 'object' || v === null) return;
  normalizeCosts((v as { costs?: unknown }).costs);
}

/** A non-null, non-array object: the only shape a JSON cost record keeps its keys in. */
function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Whether `costs` (a plain object, not an array) holds a finite, non-negative amount for every category. */
export function isValidCosts(costs: unknown): costs is Record<CostCategory, number> {
  if (!isPlainRecord(costs)) return false;
  const record = costs as Partial<Record<CostCategory, unknown>>;
  return COST_CATEGORIES.every((c) => isAmount(record[c] as number));
}

export function isValidLedger(v: unknown): v is DayLedger {
  if (typeof v !== 'object' || v === null) return false;
  const l = v as Partial<DayLedger>;
  return (
    isValidCosts(l.costs) &&
    Number.isFinite(l.reputationAtOpen) &&
    Number.isInteger(l.levelAtOpen) &&
    Array.isArray(l.boughtThisPrep) &&
    l.boughtThisPrep.every((id) => typeof id === 'string')
  );
}
