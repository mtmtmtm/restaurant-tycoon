import { useEffect, useRef } from 'react';
import { Hud } from './ui/Hud';
import { useFloorTools } from './ui/hooks/useFloorTools';
import { useSimBridge } from './ui/hooks/useSimBridge';
import { TitleScreen } from './ui/TitleScreen';
import { createTapTracker } from './ui/tapTracker';

export function App() {
  const host = useRef<HTMLDivElement>(null);
  const bridge = useSimBridge(host);
  const tools = useFloorTools(bridge.dispatch, bridge.snapshot?.empire.activeRestaurantId ?? null);
  const taps = useRef(createTapTracker());

  useEffect(() => {
    bridge.setFloorOverlay({
      selectedTile: tools.selection?.tile ?? null,
      selectedObjectId: tools.selection?.objectId,
      tool: tools.tool,
      panel: tools.panel,
      placeKind: tools.placeKind,
      placeRotation: tools.placeRotation,
      pendingMoveId: tools.pendingMoveId,
    });
  }, [
    bridge.setFloorOverlay,
    tools.selection,
    tools.tool,
    tools.panel,
    tools.placeKind,
    tools.placeRotation,
    tools.pendingMoveId,
  ]);

  return (
    <main className="app">
      <div
        ref={host}
        className="floor"
        onPointerDown={(event) => {
          if (event.pointerType === 'mouse' && event.button !== 0) return;
          taps.current.pointerDown(event.pointerId, event.clientX, event.clientY);
        }}
        onPointerMove={(event) => {
          taps.current.pointerMove(event.pointerId, event.clientX, event.clientY);
        }}
        onPointerUp={(event) => {
          const tap = taps.current.pointerUp(event.pointerId, event.clientX, event.clientY);
          if (!tap || bridge.screen !== 'play') return;
          const snapshot = bridge.readSnapshot();
          if (!snapshot) return;
          tools.applyTap(snapshot, bridge.pickTile(tap.x, tap.y));
        }}
        onPointerCancel={(event) => {
          taps.current.pointerCancel(event.pointerId);
        }}
      />
      {bridge.webglUnavailable && bridge.screen === 'play' && (
        <p className="webgl" role="status">The restaurant floor needs WebGL 2.</p>
      )}
      {bridge.screen === 'play' && bridge.snapshot ? (
        <Hud bridge={bridge} tools={tools} />
      ) : (
        <TitleScreen
          booting={bridge.screen === 'boot'}
          hasSave={bridge.hasSave}
          error={bridge.continueError}
          busy={bridge.busy}
          onContinue={bridge.continueGame}
          onNewGame={bridge.newGame}
        />
      )}
    </main>
  );
}
