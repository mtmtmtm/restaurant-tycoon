import { useState } from 'react';
import { BALANCE, secondsToTicks } from '../config/balance';
import { CATALOG, PLACEABLE_KINDS } from '../config/catalog';
import { ROLES } from '../config/recipes';
import { canUnlockSecondLocation } from '../empire/unlock';
import type { SimCommand } from '../sim/commands';
import { forecastGuests } from '../sim/economy';
import { scheduleProblem } from '../sim/schedule';
import { compareIds } from '../sim/service';
import type { SimSnapshot } from '../sim/snapshot';
import { repairCostOf } from '../sim/wear';
import { formatCash, ticksToSeconds } from './feedback';
import {
  activeSite,
  hireLimitCopy,
  hireSlotHint,
  openDayWarnings,
  roleName,
  staffCapacity,
  staffRowLabel,
  stockPressure,
  type FloorTool,
} from './floorModel';
import type { FloorTools } from './hooks/useFloorTools';

const TOOLS: readonly { id: FloorTool; label: string }[] = [
  { id: 'inspect', label: 'Inspect' },
  { id: 'place', label: 'Place' },
  { id: 'move', label: 'Move' },
  { id: 'rotate', label: 'Rotate' },
  { id: 'remove', label: 'Remove' },
];

const ROTATIONS = [0, 1, 2, 3] as const;

export function PrepPanel({
  snapshot,
  tools,
  dispatch,
  collapsed,
  onCollapsedChange,
}: {
  snapshot: SimSnapshot;
  tools: FloorTools;
  dispatch: (cmd: SimCommand) => void;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
}) {
  const site = activeSite(snapshot);
  const tickHz = snapshot.tickHz;
  const [openSec, setOpenSec] = useState(() => Math.round(ticksToSeconds(snapshot.schedule.openTick, tickHz)));
  const [closeSec, setCloseSec] = useState(() => Math.round(ticksToSeconds(snapshot.schedule.closeTick, tickHz)));
  const [portions, setPortions] = useState(10);
  /** Warnings the player has already seen and chosen to open past. */
  const [confirmedWarnings, setConfirmedWarnings] = useState<string | null>(null);

  const openTick = secondsToTicks(openSec);
  const closeTick = secondsToTicks(closeSec);
  const scheduleIssue = scheduleProblem({ openTick, closeTick });
  const previewGuests = scheduleIssue ? null : forecastGuests(snapshot.empire.sharedReputation, closeTick - openTick);
  const unlock = canUnlockSecondLocation(snapshot.empire);
  const hireable = (Object.keys(ROLES) as (keyof typeof ROLES)[]).filter((role) => ROLES[role].enabled);
  const restaurants = Object.values(snapshot.empire.restaurants).sort((a, b) => compareIds(a.id, b.id));
  const warnings = openDayWarnings(snapshot);
  const warningKey = warnings.join('\n');
  const confirming = warnings.length > 0 && confirmedWarnings === warningKey;
  const staffCap = staffCapacity(snapshot);
  const limitCopy = hireLimitCopy(staffCap);
  const slotHint = hireSlotHint(snapshot, staffCap);
  const pressure = stockPressure(snapshot);
  const stations = site
    ? Object.values(site.stations).filter((station) => CATALOG[station.kind].repairCost > 0).sort((a, b) => compareIds(a.id, b.id))
    : [];

  const openDay = () => {
    if (warnings.length > 0 && !confirming) {
      setConfirmedWarnings(warningKey);
      if (collapsed) onCollapsedChange(false);
      return;
    }
    setConfirmedWarnings(null);
    dispatch({ type: 'open_day' });
  };

  return (
    <aside className={collapsed ? 'panel left collapsed' : 'panel left'} aria-label="Preparation">
      <div className="panel-head">
        <h2>Prepare</h2>
        <button
          type="button"
          className="btn"
          aria-expanded={!collapsed}
          aria-controls="prepare-body"
          onClick={() => onCollapsedChange(!collapsed)}
        >
          {collapsed ? 'Show' : 'Hide'}
        </button>
      </div>
      {collapsed && (
        <button type="button" className="btn primary open-day" onClick={openDay}>
          {confirming ? 'Open anyway' : 'Open day'} · about {snapshot.forecastGuests} guests
        </button>
      )}
      <div id="prepare-body" hidden={collapsed}>
      <div className="tool-row" role="toolbar" aria-label="Floor tools">
        {TOOLS.map((item) => (
          <button
            key={item.id}
            type="button"
            className="btn"
            aria-pressed={tools.tool === item.id}
            onClick={() => tools.chooseTool(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      {tools.notice && <p className="notice" role="status">{tools.notice}</p>}
      {tools.tool === 'place' && (
        <>
          <div className="kind-grid">
            {PLACEABLE_KINDS.map((kind) => (
              <button
                key={kind}
                type="button"
                className="btn kind"
                aria-pressed={tools.placeKind === kind}
                onClick={() => tools.setPlaceKind(kind)}
              >
                <span>{CATALOG[kind].name}</span>
                <span>{formatCash(CATALOG[kind].cost)}</span>
              </button>
            ))}
          </div>
          <div className="tool-row" role="group" aria-label="Rotation">
            {ROTATIONS.map((rotation) => (
              <button
                key={rotation}
                type="button"
                className="btn"
                aria-pressed={tools.placeRotation === rotation}
                onClick={() => tools.setPlaceRotation(rotation)}
              >
                {rotation * 90}°
              </button>
            ))}
          </div>
          <p className="hint">Tap a floor tile to place {CATALOG[tools.placeKind].name}.</p>
        </>
      )}
      {tools.tool === 'move' && (
        <p className="hint">
          {tools.pendingMoveId ? 'Tap the destination tile.' : 'Tap a piece of furniture, then tap its new tile.'}
        </p>
      )}
      {tools.tool === 'rotate' && <p className="hint">Tap furniture to turn it a quarter turn.</p>}
      {tools.tool === 'remove' && <p className="hint">Tap furniture to remove it. A piece you placed this prep refunds in full; a starter or earlier-day piece refunds half its own price.</p>}

      {warnings.length > 0 && (
        <ul className="reasons" aria-label="Before opening">
          {warnings.map((warning) => <li key={warning}>{warning}</li>)}
        </ul>
      )}
      <button type="button" className="btn primary open-day" onClick={openDay}>
        {confirming ? 'Open anyway' : 'Open day'} · about {snapshot.forecastGuests} guests
      </button>

      <details>
        <summary>
          Staff {staffCap.count}/{staffCap.max}
          {limitCopy ? ' · full' : ''}
          {slotHint ? ' · room for a chef' : ''}
        </summary>
        <div className="stack">
          {limitCopy && <p className="hint">{limitCopy}</p>}
          {slotHint && <p className="hint">{slotHint}</p>}
          <div className="tool-row">
            {hireable.map((role) => (
              <button
                key={role}
                type="button"
                className="btn"
                disabled={staffCap.atCap}
                onClick={() => dispatch({ type: 'hire_staff', role })}
              >
                Hire {roleName(role)} · {formatCash(ROLES[role].wage)}/day
              </button>
            ))}
          </div>
          <ul className="plain">
            {Object.values(snapshot.staff).sort((a, b) => compareIds(a.id, b.id)).map((member) => (
              <li key={member.id}>
                <span>{staffRowLabel(member)}</span>
                <button type="button" className="btn danger" onClick={() => dispatch({ type: 'fire_staff', staffId: member.id })}>
                  Fire
                </button>
              </li>
            ))}
          </ul>
        </div>
      </details>

      <details>
        <summary className={pressure.ingredients || pressure.plates ? 'stock-urgent' : undefined}>
          Ingredients and repairs
          {(pressure.ingredients || pressure.plates) ? ' · low' : ''}
        </summary>
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            dispatch({ type: 'buy_ingredients', portions });
          }}
        >
          <p>
            In stock:{' '}
            <span className={pressure.ingredients ? 'stock-urgent' : undefined}>
              {site?.inventory.ingredients ?? 0} ingredients{pressure.ingredients ? ' · low' : ''}
            </span>
            ,{' '}
            <span className={pressure.plates ? 'stock-urgent' : undefined}>
              {site?.inventory.cleanPlates ?? 0} clean plates{pressure.plates ? ' · low' : ''}
            </span>
            , {site?.inventory.dirtyPlates ?? 0} dirty.
          </p>
          <label htmlFor="buy-portions">
            Portions at {formatCash(BALANCE.dishBuyPrice)} each
            <input
              id="buy-portions"
              type="number"
              inputMode="numeric"
              min={1}
              max={BALANCE.maxIngredientPurchase}
              value={portions}
              onChange={(event) => {
                const next = event.target.valueAsNumber;
                if (Number.isFinite(next)) setPortions(next);
              }}
            />
          </label>
          <button type="submit" className="btn">
            Buy {Number.isInteger(portions) ? portions : 0} · {formatCash((Number.isInteger(portions) ? portions : 0) * BALANCE.dishBuyPrice)}
          </button>
        </form>
        <ul className="plain">
          {stations.map((station) => {
            const cost = repairCostOf(station);
            const name = CATALOG[station.kind].name;
            return (
              <li key={station.id}>
                <span>
                  {name} · {station.condition <= 0 ? 'Broken' : `${station.condition}/${BALANCE.equipmentConditionMax}`}
                </span>
                {cost > 0 ? (
                  <button type="button" className="btn" onClick={() => dispatch({ type: 'repair_equipment', targetId: station.id })}>
                    Repair · {formatCash(cost)}
                  </button>
                ) : (
                  <span>Full</span>
                )}
              </li>
            );
          })}
        </ul>
      </details>

      <details>
        <summary>Hours</summary>
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            dispatch({ type: 'set_schedule', openTick, closeTick });
          }}
        >
          <label htmlFor="schedule-open">
            Doors open (seconds after the day starts)
            <input
              id="schedule-open"
              type="number"
              inputMode="numeric"
              min={0}
              max={BALANCE.maxOpenWindowSeconds}
              value={openSec}
              onChange={(event) => {
                const next = event.target.valueAsNumber;
                if (Number.isFinite(next)) setOpenSec(next);
              }}
            />
          </label>
          <label htmlFor="schedule-close">
            Doors close (seconds, at most {BALANCE.maxOpenWindowSeconds})
            <input
              id="schedule-close"
              type="number"
              inputMode="numeric"
              min={1}
              max={BALANCE.maxOpenWindowSeconds}
              value={closeSec}
              onChange={(event) => {
                const next = event.target.valueAsNumber;
                if (Number.isFinite(next)) setCloseSec(next);
              }}
            />
          </label>
          <p className="hint">
            {scheduleIssue ?? `This window expects about ${previewGuests ?? 0} guests. 300 seconds is five minutes at 1×.`}
          </p>
          <button type="submit" className="btn">Apply hours</button>
        </form>
      </details>

      <details>
        <summary>Locations</summary>
        <div className="stack">
          <ul className="plain">
            {restaurants.map((restaurant) => {
              const active = restaurant.id === snapshot.empire.activeRestaurantId;
              return (
                <li key={restaurant.id}>
                  <button
                    type="button"
                    className="btn"
                    aria-current={active ? 'true' : undefined}
                    onClick={() => {
                      if (!active) dispatch({ type: 'set_active_restaurant', restaurantId: restaurant.id });
                    }}
                  >
                    {restaurant.name}{active ? ' · open tonight' : ''}
                  </button>
                </li>
              );
            })}
          </ul>
          <button type="button" className="btn" onClick={() => dispatch({ type: 'unlock_restaurant' })}>
            Unlock second location · {formatCash(BALANCE.secondLocation.cost)}
          </button>
          {!unlock.ok && (
            <ul className="reasons">
              {unlock.reasons.map((reason) => <li key={reason}>{reason}</li>)}
            </ul>
          )}
        </div>
      </details>
      </div>
    </aside>
  );
}
