import { describe, it, expect } from 'vitest';
import { BALANCE } from '../../src/config/balance';
import { CATALOG, PLACEABLE_KINDS } from '../../src/config/catalog';
import { RECIPES, ROLES, type DishId } from '../../src/config/recipes';

describe('BALANCE', () => {
  it('pins starting cash and tick rate from spec', () => {
    expect(BALANCE.startingCash).toBe(1000);
    expect(BALANCE.tickHz).toBe(20);
    expect(BALANCE.dishSellPrice).toBe(12);
    expect(BALANCE.tileCapacity).toBe(2);
  });
});

describe('config smoke', () => {
  it('pins remaining Global Constraints defaults', () => {
    expect(BALANCE.speeds).toEqual([1, 2, 4]);
    expect(BALANCE.startingReputation).toBe(50);
    expect(BALANCE.startingLevel).toBe(1);
    expect(BALANCE.startingPlates).toBe(20);
    expect(BALANCE.startingIngredientPortions).toBe(20);
    expect(BALANCE.dishBuyPrice).toBe(2);
    expect(BALANCE.wages).toMatchObject({ chef: 25, waiter: 20, cleaner: 15 });
    expect(BALANCE.patienceSeconds).toBe(90);
    expect(BALANCE.eatSeconds).toBe(10);
    expect(BALANCE.repOnSuccess).toBe(1);
    expect(BALANCE.repOnImpatientLeave).toBe(-2);
    expect([...BALANCE.levelBands]).toEqual([
      { level: 1, minReputation: 0, maxReputation: 59 },
      { level: 2, minReputation: 60, maxReputation: 79 },
      { level: 3, minReputation: 80, maxReputation: 100 },
    ]);
    expect(BALANCE.debtBailoutFloor).toBe(-200);
    expect(BALANCE.secondLocation).toEqual({ minRestaurantLevel: 3, minSharedReputation: 80, cost: 500 });
    expect(BALANCE.campaignWinLevel).toBe(3);
    expect(BALANCE.defaultOpenWindowSeconds).toBe(300);
    expect(BALANCE.forecastGuestsAtReferenceRep).toBe(12);
    expect(BALANCE.forecastReferenceReputation).toBe(50);
  });

  it('exposes catalog with disabled cashier/sushi hooks', () => {
    for (const kind of ['entrance', 'table', 'chair', 'fridge', 'prep', 'cooker', 'pass', 'dishwasher', 'bin', 'decor'] as const) {
      expect(CATALOG[kind].enabled).toBe(true);
    }
    expect(CATALOG.cashier_counter.enabled).toBe(false);
    expect(CATALOG.sushi_belt.enabled).toBe(false);
    expect(PLACEABLE_KINDS).not.toContain('cashier_counter');
    expect(PLACEABLE_KINDS).not.toContain('sushi_belt');
  });

  it('exposes the single MVP recipe and role wages', () => {
    const dish: DishId = 'house_special';
    expect(RECIPES[dish].sellPrice).toBe(12);
    expect(RECIPES[dish].buyPrice).toBe(2);
    expect(RECIPES[dish].steps.map((s) => s.station)).toEqual(['fridge', 'prep', 'cooker', 'pass']);
    expect(ROLES.chef.wage).toBe(25);
    expect(ROLES.cashier.enabled).toBe(false);
  });
});
