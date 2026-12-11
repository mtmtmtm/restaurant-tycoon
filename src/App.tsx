import { useEffect, useRef, useState } from 'react';
import { BALANCE } from './config/balance';
import { GameRenderer } from './render/GameRenderer';
import { SEA_GLASS } from './render/palette';
import { GameSim } from './sim/GameSim';
import type { Tile } from './sim/types';

export function App() {
  const host = useRef<HTMLDivElement>(null);
  const renderer = useRef<GameRenderer | null>(null);
  const pointerStart = useRef<{ x: number; y: number } | null>(null);
  const [tile, setTile] = useState<Tile | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const view = new GameRenderer();
    try {
      view.mount(el);
    } catch {
      view.dispose();
      setUnavailable(true);
      return;
    }
    renderer.current = view;

    const sim = GameSim.newGame({ seed: 2026 });
    // Start the demo just after the first party arrives at the starter floor.
    if (sim.dispatch({ type: 'open_day' }).ok) sim.step(280);
    let snapshot = sim.getSnapshot();
    const tickMs = 1000 / snapshot.tickHz;
    let previous = performance.now();
    let elapsed = 0;
    let frame: number;
    view.render(snapshot, 0);

    const animate = (now: number) => {
      elapsed = Math.min(elapsed + now - previous, tickMs * BALANCE.maxTicksPerFrame);
      previous = now;
      const ticks = Math.floor(elapsed / tickMs);
      if (ticks > 0) {
        sim.step(ticks);
        snapshot = sim.getSnapshot();
        elapsed -= ticks * tickMs;
      }
      view.render(snapshot, elapsed / tickMs);
      if (snapshot.phase !== 'summary') frame = requestAnimationFrame(animate);
    };
    frame = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(frame);
      renderer.current = null;
      view.dispose();
    };
  }, []);

  return (
    <main
      style={{
        position: 'fixed',
        inset: 0,
        background: SEA_GLASS.ground,
        color: SEA_GLASS.line,
        fontFamily: 'system-ui, sans-serif',
      }}
    >
      <div
        ref={host}
        onPointerDown={(event) => {
          if (event.isPrimary) pointerStart.current = { x: event.clientX, y: event.clientY };
        }}
        onClick={(event) => {
          const start = pointerStart.current;
          if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) return;
          setTile(renderer.current?.pickTile(event.clientX, event.clientY) ?? null);
        }}
        style={{ position: 'absolute', inset: 0 }}
      />
      <header style={{ position: 'absolute', top: 'clamp(16px, 4vw, 38px)', left: 'clamp(16px, 4vw, 44px)', pointerEvents: 'none' }}>
        <h1 style={{ margin: 0, fontFamily: 'Georgia, serif', fontSize: 'clamp(22px, 4vw, 38px)', fontWeight: 500 }}>
          Sea Glass Canteen
        </h1>
      </header>
      {unavailable ? (
        <p role="status" style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', pointerEvents: 'none' }}>
          The restaurant view requires WebGL 2.
        </p>
      ) : (
        <footer style={{
          position: 'absolute', left: 'clamp(16px, 4vw, 44px)', bottom: 'clamp(16px, 4vw, 32px)',
          display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '4px 18px',
          fontSize: 13, pointerEvents: 'none', background: SEA_GLASS.ground,
        }}>
          <span>Drag to pan · Scroll or pinch to zoom · Tap or click a tile</span>
          <output aria-live="polite">{tile ? `Tile (${tile.x}, ${tile.y})` : 'No tile selected'}</output>
        </footer>
      )}
    </main>
  );
}
