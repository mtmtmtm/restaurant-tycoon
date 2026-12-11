/**
 * Recipes and staff roles. MVP has exactly one dish.
 * Pure data: no DOM, render, or UI imports.
 */
import { BALANCE } from './balance';
import type { StationKind } from './catalog';

export type DishId = 'house_special';

export interface RecipeStep {
  readonly station: StationKind;
  /** Work time at the station, in sim seconds at 1×. */
  readonly seconds: number;
}

export interface RecipeDef {
  readonly id: DishId;
  readonly name: string;
  /** Ingredient portions reserved/consumed at prep start. */
  readonly ingredientPortions: number;
  readonly buyPrice: number;
  readonly sellPrice: number;
  /** Ordered chef pipeline: fridge → prep → cook → pass. */
  readonly steps: readonly RecipeStep[];
}

export const RECIPES: Readonly<Record<DishId, RecipeDef>> = {
  house_special: {
    id: 'house_special',
    name: 'House Special',
    ingredientPortions: 1,
    buyPrice: BALANCE.dishBuyPrice,
    sellPrice: BALANCE.dishSellPrice,
    steps: [
      { station: 'fridge', seconds: 2 },
      { station: 'prep', seconds: 4 },
      { station: 'cooker', seconds: 6 },
      { station: 'pass', seconds: 1 },
    ],
  },
};

export const DEFAULT_DISH: DishId = 'house_special';

export type RoleId = 'chef' | 'waiter' | 'cleaner' | 'cashier';

export interface RoleDef {
  readonly id: RoleId;
  readonly name: string;
  /** Wage charged once at end of day. */
  readonly wage: number;
  /** Tiles per second at 1×. */
  readonly walkSpeed: number;
  /** false = data hook only (not hireable / no AI in MVP). */
  readonly enabled: boolean;
  /** Headcount at new game. */
  readonly startingCount: number;
}

export const ROLES: Readonly<Record<RoleId, RoleDef>> = {
  chef: { id: 'chef', name: 'Chef', wage: BALANCE.wages.chef, walkSpeed: 2, enabled: true, startingCount: 1 },
  waiter: { id: 'waiter', name: 'Waiter', wage: BALANCE.wages.waiter, walkSpeed: 2.5, enabled: true, startingCount: 1 },
  cleaner: { id: 'cleaner', name: 'Cleaner', wage: BALANCE.wages.cleaner, walkSpeed: 2, enabled: true, startingCount: 1 },
  cashier: { id: 'cashier', name: 'Cashier', wage: BALANCE.wages.cashier, walkSpeed: 2, enabled: false, startingCount: 0 },
};
