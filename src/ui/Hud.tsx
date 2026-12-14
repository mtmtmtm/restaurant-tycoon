import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { commandMessages, cashStatus, clockLabel, forecastLabel, formatCash, phaseLabel } from './feedback';
import { activeSite, fairnessAlerts, repProgress, shouldAutoOpenInspect, stockPressure } from './floorModel';
import { hudChromeInsets, type Box } from './hudChrome';
import type { FloorTools } from './hooks/useFloorTools';
import type { SimBridge } from './hooks/useSimBridge';
import { DaySummary } from './DaySummary';
import { Inspectors } from './Inspectors';
import { PrepPanel } from './PrepPanel';
import { ServiceControls } from './ServiceControls';

const COLLAPSE_KEY = 'sea-glass-hud-collapse';

interface CollapsePrefs {
  /** True hides the panel body. Prepare starts open; Inspect starts as an empty drawer. */
  prepare: boolean;
  inspect: boolean;
  /** The player chose Inspect's open state, so a phase change does not override it. */
  inspectUserSet: boolean;
}

function readCollapse(): CollapsePrefs {
  const fallback: CollapsePrefs = { prepare: false, inspect: true, inspectUserSet: false };
  try {
    const raw = sessionStorage.getItem(COLLAPSE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<CollapsePrefs>;
    return {
      prepare: parsed.prepare === true,
      inspect: parsed.inspect !== false,
      inspectUserSet: parsed.inspectUserSet === true,
    };
  } catch {
    return fallback;
  }
}

function boxOf(el: HTMLElement | null): Box | null {
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return null;
  return {
    left: rect.left,
    right: rect.right,
    top: rect.top,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  };
}

export function Hud({ bridge, tools }: { bridge: SimBridge; tools: FloorTools }) {
  const snapshot = bridge.snapshot;
  const tab = tools.panel === 'inspect' ? 'people' : 'build';
  const [collapse, setCollapse] = useState(readCollapse);
  const hudRef = useRef<HTMLDivElement>(null);
  const topRef = useRef<HTMLElement>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const prepareRef = useRef<HTMLDivElement>(null);
  const inspectRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const seenSelection = useRef('');

  const selectionId = tools.selection
    ? `${tools.selection.tile.x},${tools.selection.tile.y},${tools.selection.explicitStaffId ?? tools.selection.objectId ?? ''}`
    : '';
  const phase = snapshot?.phase;
  const showBuild = phase === 'prep';

  useEffect(() => {
    try {
      sessionStorage.setItem(COLLAPSE_KEY, JSON.stringify(collapse));
    } catch {
      /* private mode */
    }
  }, [collapse]);

  useEffect(() => {
    if (!selectionId || selectionId === seenSelection.current) {
      seenSelection.current = selectionId;
      return;
    }
    seenSelection.current = selectionId;
    if (!shouldAutoOpenInspect(showBuild, tools.tool, tools.selection?.explicitStaffId)) return;
    setCollapse((current) => (current.inspect ? { ...current, inspect: false } : current));
  }, [selectionId, showBuild, tools.tool, tools.selection?.explicitStaffId]);

  useEffect(() => {
    if (!phase) return;
    setCollapse((current) => {
      if (current.inspectUserSet) return current;
      const inspect = phase === 'prep';
      if (current.inspect === inspect) return current;
      return { ...current, inspect };
    });
  }, [phase]);

  useLayoutEffect(() => {
    const rootEl = hudRef.current?.closest('.app');
    if (!(rootEl instanceof HTMLElement)) return;
    const measure = () => {
      const root = rootEl.getBoundingClientRect();
      bridge.setChrome(hudChromeInsets(
        { left: root.left, right: root.right, top: root.top, bottom: root.bottom, width: root.width, height: root.height },
        {
          topbar: boxOf(topRef.current),
          dock: boxOf(dockRef.current),
          prepare: boxOf(prepareRef.current),
          inspect: boxOf(inspectRef.current),
        },
      ));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(rootEl);
    for (const el of [topRef.current, stackRef.current, prepareRef.current, inspectRef.current, dockRef.current]) {
      if (el) observer.observe(el);
    }
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
      bridge.setChrome({ left: 0, right: 0, top: 0, bottom: 0 });
    };
  }, [bridge.setChrome, collapse.prepare, collapse.inspect, showBuild, snapshot?.phase]);

  if (!snapshot) return null;

  const site = activeSite(snapshot);
  const debt = cashStatus(snapshot.empire.cash);
  const peopleOn = !showBuild || tab === 'people';
  const buildOn = showBuild && tab === 'build';
  const messages = bridge.commandError ? commandMessages(bridge.commandError) : [];
  const pressure = stockPressure(snapshot);
  const standing = repProgress(snapshot.empire.restaurantLevel, snapshot.empire.sharedReputation);
  const prep = snapshot.phase === 'prep';
  const urgentAlerts = fairnessAlerts(snapshot).filter((alert) => alert.tone === 'urgent').length;

  return (
    <div className="hud" ref={hudRef}>
      <header className="topbar" ref={topRef}>
        <p className="brand">Sea Glass Canteen</p>
        <ul className="stats">
          <li className="stat-cash">
            <span>Cash</span> <strong>{formatCash(snapshot.empire.cash)}</strong>
            {debt ? <em> {debt}</em> : null}
          </li>
          <li className="stat-time">
            <span>Day</span> <strong>{snapshot.day}</strong>
          </li>
          <li>
            <span>Phase</span> <strong>{phaseLabel(snapshot.phase)}{bridge.paused ? ' · paused' : ''}</strong>
          </li>
          <li className="stat-time">
            <span>Clock</span> <strong>{clockLabel(snapshot)}</strong>
          </li>
          {prep && (
            <li>
              <span>Forecast</span> <strong>{forecastLabel(snapshot.forecastGuests)}</strong>
            </li>
          )}
          <li className="stat-rep">
            <span>Level</span> <strong aria-label={standing.label}>{standing.text}</strong>
          </li>
          <li className={pressure.ingredients ? 'stat-urgent' : undefined}>
            <span>Ingredients</span>{' '}
            <strong>{site?.inventory.ingredients ?? 0}{pressure.ingredients ? ' · low' : ''}</strong>
          </li>
          <li className={pressure.plates ? 'stat-urgent' : undefined}>
            <span>Plates</span>{' '}
            <strong>{site?.inventory.cleanPlates ?? 0}{pressure.plates ? ' · low' : ''}</strong>
          </li>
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

      <div className="bottom-stack" ref={stackRef}>
        {showBuild && (
          <div className="tabbar" role="tablist" aria-label="Panels">
            <button
              type="button"
              role="tab"
              className="btn"
              aria-selected={tab === 'build'}
              onClick={() => {
                tools.setPanel('prepare');
                setCollapse((current) => ({ ...current, prepare: false }));
              }}
            >
              Prepare
            </button>
            <button
              type="button"
              role="tab"
              className="btn"
              aria-selected={tab === 'people'}
              onClick={() => {
                tools.setPanel('inspect');
                setCollapse((current) => ({ ...current, inspect: false }));
              }}
            >
              Inspect{urgentAlerts > 0 ? ` · ${urgentAlerts}` : ''}
            </button>
          </div>
        )}
        {showBuild && (
          <div ref={prepareRef} className={buildOn ? 'panel-slot slot-build on' : 'panel-slot slot-build'}>
            <PrepPanel
              snapshot={snapshot}
              tools={tools}
              dispatch={bridge.dispatch}
              collapsed={collapse.prepare}
              onCollapsedChange={(prepare) => setCollapse((current) => ({ ...current, prepare }))}
            />
          </div>
        )}
        <div ref={inspectRef} className={peopleOn ? 'panel-slot slot-people on' : 'panel-slot slot-people'}>
          <Inspectors
            snapshot={snapshot}
            tools={tools}
            dispatch={bridge.dispatch}
            collapsed={collapse.inspect}
            onCollapsedChange={(inspect) => setCollapse((current) => ({ ...current, inspect, inspectUserSet: true }))}
          />
        </div>
        <div className="dock" ref={dockRef}>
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
