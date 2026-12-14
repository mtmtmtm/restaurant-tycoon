import { useEffect, useState } from 'react';
import { BALANCE } from '../config/balance';
import { CATALOG } from '../config/catalog';
import { isTableKind } from '../sim/layout';
import type { SimCommand } from '../sim/commands';
import type { SimSnapshot } from '../sim/snapshot';
import { repairCostOf } from '../sim/wear';
import { formatCash, formatRemainingSeconds, formatSatisfaction } from './feedback';
import {
  activeSite,
  fairnessAlerts,
  inspectTile,
  listServiceTasks,
  orderLine,
  partyRows,
  partyStatusLabel,
  roleName,
  staffChoice,
  staffGivenName,
  staffOnDuty,
  staffRowLabel,
  tableIndex,
  type TaskChoice,
} from './floorModel';
import { partyPayment } from '../sim/parties';
import type { FloorTools } from './hooks/useFloorTools';

export function Inspectors({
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
  const selection = tools.selection;
  const tile = selection ? inspectTile(snapshot, selection.tile) : null;
  const object = selection?.objectId ? site?.objects[selection.objectId] : undefined;
  const station = object?.serviceId ? site?.stations[object.serviceId] : undefined;
  const table = object?.serviceId && object && isTableKind(object.kind) ? site?.tables[object.serviceId] : undefined;
  const party = table?.partyId ? snapshot.service.parties[table.partyId] : undefined;
  const alerts = fairnessAlerts(snapshot);
  const tasks = listServiceTasks(snapshot);
  const parties = partyRows(snapshot);
  const staff = staffOnDuty(snapshot);
  const live = snapshot.phase === 'service' || snapshot.phase === 'closing';
  const [taskId, setTaskId] = useState<string | null>(null);
  const [staffId, setStaffId] = useState<string | null>(null);
  const [priority, setPriority] = useState(1);
  const [openParty, setOpenParty] = useState<string | null>(null);

  useEffect(() => {
    const next = staffChoice(selection);
    if (next) setStaffId(next);
  }, [selection]);

  const chosen = tasks.find((task) => task.taskId === taskId) ?? null;
  const urgent = alerts.filter((alert) => alert.tone === 'urgent').length;
  const tables = tableIndex(snapshot);
  const bill = party ? partyPayment(party, snapshot.service.orders) : null;
  const chosenStaff = staffId ? snapshot.staff[staffId] : undefined;

  return (
    <aside className={collapsed ? 'panel right collapsed' : 'panel right'} aria-label="Inspector">
      <div className="panel-head">
        <h2>Inspect</h2>
        <button
          type="button"
          className="btn"
          aria-expanded={!collapsed}
          aria-controls="inspect-body"
          onClick={() => onCollapsedChange(!collapsed)}
        >
          {collapsed ? (urgent > 0 ? `Show · ${urgent}` : 'Show') : 'Hide'}
        </button>
      </div>
      <div id="inspect-body" hidden={collapsed}>
      {alerts.length > 0 && (
        <ul className="alerts">
          {alerts.map((alert) => <li key={alert.id} className={alert.tone}>{alert.text}</li>)}
        </ul>
      )}
      {tile ? (
        <div className="stack">
          <p>Tile ({tile.tile.x}, {tile.tile.y})</p>
          {tile.wall && <p>Divider wall</p>}
          <p>
            {tile.actorCount >= BALANCE.tileCapacity
              ? `Tile is full (${tile.actorCount}/${BALANCE.tileCapacity})`
              : `${tile.actorCount} on this tile`}
          </p>
          {object && (
            <>
              <p>{CATALOG[object.kind].name} · turned {object.rotation * 90}°</p>
              {station && (
                <p>
                  Condition {station.condition <= 0 ? 'broken' : `${station.condition}/${BALANCE.equipmentConditionMax}`}
                  <progress value={Math.max(0, station.condition)} max={BALANCE.equipmentConditionMax} />
                </p>
              )}
              {station && snapshot.phase === 'prep' && repairCostOf(station) > 0 && (
                <button type="button" className="btn" onClick={() => dispatch({ type: 'repair_equipment', targetId: station.id })}>
                  Repair · {formatCash(repairCostOf(station))}
                </button>
              )}
              {table && (
                <p>
                  {tables.get(table.id) ? `Table ${tables.get(table.id)} · ` : ''}
                  {table.seatCount} seats
                  {table.dirty ? ' · dirty' : ''}
                  {table.plates > 0 ? ` · ${table.plates} plates` : ''}
                </p>
              )}
              {party && (
                <p>Party of {party.size} · {partyStatusLabel(party.status)}</p>
              )}
              {bill && bill.served > 0 && (
                <p>Bill {formatCash(bill.revenue)} · tip {formatCash(bill.tip)}</p>
              )}
            </>
          )}
          {tile.staffIds.length > 0 && (
            <ul className="plain">
              {tile.staffIds.map((id) => {
                const member = snapshot.staff[id];
                return <li key={id}>{member ? staffRowLabel(member) : id}</li>;
              })}
            </ul>
          )}
        </div>
      ) : (
        <p className="hint">Tap the floor to inspect a tile, a station, or someone on duty.</p>
      )}

      {parties.length > 0 && (
        <>
          <h3>Guests</h3>
          <ul className="plain">
            {parties.map((partyRow) => (
              <li key={partyRow.id}>
                <button
                  type="button"
                  className="btn"
                  aria-expanded={openParty === partyRow.id}
                  onClick={() => setOpenParty((current) => (current === partyRow.id ? null : partyRow.id))}
                >
                  {partyRow.headline} · {partyRow.statusLabel}
                  {partyRow.patienceLeft !== null ? ` · ${Math.ceil(partyRow.patienceLeft)}s` : ''}
                </button>
                {openParty === partyRow.id && (
                  <div className="stack">
                    {partyRow.patienceLeft !== null && (
                      <p>
                        Patience {Math.ceil(partyRow.patienceLeft)}s of {partyRow.patienceMax}s
                        <meter
                          min={0}
                          max={partyRow.patienceMax}
                          value={partyRow.patienceLeft}
                          aria-label="Patience remaining"
                        />
                      </p>
                    )}
                    {partyRow.satisfaction !== null && <p>Satisfaction {formatSatisfaction(partyRow.satisfaction)}</p>}
                    {partyRow.orders.length === 0 && <p>No order yet.</p>}
                    <ul className="reasons">
                      {partyRow.orders.map((order) => (
                        <li key={order.id}>{orderLine(order)}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      <h3>Staff</h3>
      <ul className="plain">
        {staff.map((member) => (
          <li key={member.id}>
            <button
              type="button"
              className="btn"
              aria-pressed={staffId === member.id}
              onClick={() => {
                if (member.tile) tools.inspectAt(snapshot, member.tile, member.id);
                else setStaffId(member.id);
              }}
            >
              {staffRowLabel(member)}
              {member.travel ? ' · walking' : ''}
            </button>
          </li>
        ))}
      </ul>

      {live && (
        <>
          <h3>Reassign</h3>
          <p className="hint">A job names its person only while they are walking to it.</p>
          {tasks.length === 0 ? (
            <p className="hint">No open jobs.</p>
          ) : (
            <ul className="plain">
              {tasks.map((task) => (
                <li key={task.taskId}>
                  <TaskButton task={task} pressed={taskId === task.taskId} staffName={travelerName(snapshot, task)} onPick={() => setTaskId(task.taskId)} />
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              if (staffId && taskId) dispatch({ type: 'reassign_staff', staffId, taskId });
            }}
          >
            Reassign {chosenStaff ? staffGivenName(chosenStaff.id) : 'staff'}
            {chosen ? ` to ${chosen.label}` : ''}
          </button>
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              if (!taskId) return;
              dispatch({ type: 'set_task_priority', taskId, priority });
            }}
          >
            <label htmlFor="task-priority">
              Priority for the selected job (higher runs first)
              <input
                id="task-priority"
                type="number"
                inputMode="numeric"
                value={priority}
                onChange={(event) => {
                  const next = event.target.valueAsNumber;
                  if (Number.isFinite(next)) setPriority(next);
                }}
              />
            </label>
            <button type="submit" className="btn">Set priority</button>
          </form>
        </>
      )}
      </div>
    </aside>
  );
}

function travelerName(snapshot: SimSnapshot, task: TaskChoice): string | null {
  if (!task.travelerId) return null;
  const member = snapshot.staff[task.travelerId];
  return member ? staffGivenName(member.id) : task.travelerId;
}

function TaskButton({
  task,
  pressed,
  staffName,
  onPick,
}: {
  task: TaskChoice;
  pressed: boolean;
  staffName: string | null;
  onPick: () => void;
}) {
  const warning = task.warning === 'no_path' ? 'no path' : task.warning === 'stuck' ? 'stuck' : null;
  return (
    <button type="button" className="btn" aria-pressed={pressed} onClick={onPick}>
      <span>{task.label}</span>
      <span>{roleName(task.role)}{staffName ? ` · ${staffName} walking` : ''}</span>
      <span>
        {formatRemainingSeconds(task.remainingSeconds)}
        {warning ? ` · ${warning}` : ''}
      </span>
      <progress value={task.elapsedTicks} max={Math.max(1, task.durationTicks)} />
    </button>
  );
}
