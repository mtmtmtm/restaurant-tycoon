import { useState } from 'react';
import { commandMessages, cashStatus, clockLabel, formatCash, phaseLabel } from './feedback';
import { activeSite } from './floorModel';
import type { FloorTools } from './hooks/useFloorTools';
import type { SimBridge } from './hooks/useSimBridge';
import { DaySummary } from './DaySummary';
import { Inspectors } from './Inspectors';
import { PrepPanel } from './PrepPanel';
import { ServiceControls } from './ServiceControls';

export function Hud({ bridge, tools }: { bridge: SimBridge; tools: FloorTools }) {
  const snapshot = bridge.snapshot;
  const [tab, setTab] = useState<'build' | 'people'>('build');
  if (!snapshot) return null;

  const site = activeSite(snapshot);
  const debt = cashStatus(snapshot.empire.cash);
  const showBuild = snapshot.phase === 'prep';
  const peopleOn = !showBuild || tab === 'people';
  const buildOn = showBuild && tab === 'build';
  const messages = bridge.commandError ? commandMessages(bridge.commandError) : [];

  return (
    <div className="hud">
      <header className="topbar">
        <p className="brand">Sea Glass Canteen</p>
        <ul className="stats">
          <li><span>Cash</span> <strong>{formatCash(snapshot.empire.cash)}</strong>{debt ? <em> {debt}</em> : null}</li>
          <li><span>Day</span> <strong>{snapshot.day}</strong></li>
          <li><span>Phase</span> <strong>{phaseLabel(snapshot.phase)}{bridge.paused ? ' · paused' : ''}</strong></li>
          <li><span>Clock</span> <strong>{clockLabel(snapshot)}</strong></li>
          <li><span>Reputation</span> <strong>{snapshot.empire.sharedReputation}</strong></li>
          <li><span>Level</span> <strong>{snapshot.empire.restaurantLevel}</strong></li>
          <li><span>Ingredients</span> <strong>{site?.inventory.ingredients ?? 0}</strong></li>
          <li><span>Plates</span> <strong>{site?.inventory.cleanPlates ?? 0}</strong></li>
          {snapshot.phase !== 'prep' && snapshot.phase !== 'summary' && (
            <li><span>Queue</span> <strong>{snapshot.service.queue.length}</strong></li>
          )}
        </ul>
        <p className="sr-only" aria-live="polite">Day {snapshot.day}, {phaseLabel(snapshot.phase)}</p>
      </header>

      {messages.length > 0 && (
        <div className="banner" role="alert">
          <ul className="reasons">
            {messages.map((message, index) => <li key={`${message}-${index}`}>{message}</li>)}
          </ul>
          <button type="button" className="btn" onClick={bridge.dismissCommandError}>Dismiss</button>
        </div>
      )}
      {bridge.saveError && (
        <div className="banner" role="status">
          <p>Autosave failed: {bridge.saveError}</p>
          <button type="button" className="btn" onClick={bridge.dismissSaveError}>Dismiss</button>
        </div>
      )}

      <div className="hud-spacer" />

      <div className="bottom-stack">
        {showBuild && (
          <div className="tabbar" role="tablist" aria-label="Panels">
            <button type="button" role="tab" className="btn" aria-selected={tab === 'build'} onClick={() => setTab('build')}>
              Prepare
            </button>
            <button type="button" role="tab" className="btn" aria-selected={tab === 'people'} onClick={() => setTab('people')}>
              Inspect
            </button>
          </div>
        )}
        {showBuild && (
          <div className={buildOn ? 'panel-slot slot-build on' : 'panel-slot slot-build'}>
            <PrepPanel snapshot={snapshot} tools={tools} dispatch={bridge.dispatch} />
          </div>
        )}
        <div className={peopleOn ? 'panel-slot slot-people on' : 'panel-slot slot-people'}>
          <Inspectors snapshot={snapshot} tools={tools} dispatch={bridge.dispatch} />
        </div>
        <div className="dock">
          <div className="dock-bar">
            <p className="hint">Tap a tile. Drag to pan. Pinch or scroll to zoom.</p>
            <button type="button" className="btn" onClick={bridge.resetView}>Reset view</button>
            <ServiceControls
              phase={snapshot.phase}
              paused={bridge.paused}
              speed={bridge.speed}
              onPause={bridge.setPaused}
              onSpeed={bridge.setSpeed}
              onCloseDay={() => bridge.dispatch({ type: 'close_day' })}
              onNextDay={() => bridge.dispatch({ type: 'next_day' })}
            />
          </div>
        </div>
      </div>

      {snapshot.phase === 'summary' && (
        <DaySummary summary={snapshot.lastSummary} onNextDay={() => bridge.dispatch({ type: 'next_day' })} />
      )}
    </div>
  );
}
