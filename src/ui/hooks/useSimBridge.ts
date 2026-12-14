/**
 * Owns the live sim, autosave, and the animation frame that steps service.
 * Pan and pinch stay on the renderer (it already calls the camera). Taps use
 * `pickTile`; "Reset view" calls `setView`.
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { BALANCE } from '../../config/balance';
import { Autosaver } from '../../persistence/autosave';
import { getDefaultStore, type LocalStore } from '../../persistence/localStore';
import { GameRenderer, type FloorToolOverlay } from '../../render/GameRenderer';
import type { ViewChrome } from '../../render/isoCamera';
import type { CommandResult, SimCommand } from '../../sim/commands';
import { GameSim } from '../../sim/GameSim';
import type { SimSnapshot } from '../../sim/snapshot';
import type { Tile } from '../../sim/types';
import { errorMessage, type CommandFailure } from '../feedback';
import { advanceSimClock, clampSpeed, type SimClock } from '../simClock';

const UI_PUSH_MS = 200;

export interface SimBridge {
  screen: 'boot' | 'title' | 'play';
  hasSave: boolean;
  continueError: string | null;
  busy: boolean;
  snapshot: SimSnapshot | null;
  paused: boolean;
  speed: number;
  commandError: CommandFailure | null;
  saveError: string | null;
  webglUnavailable: boolean;
  continueGame: () => void;
  newGame: () => void;
  dismissCommandError: () => void;
  dismissSaveError: () => void;
  setPaused: (paused: boolean) => void;
  setSpeed: (speed: number) => void;
  dispatch: (cmd: SimCommand) => CommandResult;
  /** Latest sim snapshot, also pushed into React for the HUD. */
  readSnapshot: () => SimSnapshot | null;
  pickTile: (clientX: number, clientY: number) => Tile | null;
  resetView: () => void;
  setFloorOverlay: (overlay: FloorToolOverlay | null) => void;
  /** Pixels of HUD covering the floor. The camera fits into the rest. */
  setChrome: (chrome: ViewChrome) => void;
}

function freshSeed(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const n = buf[0] ?? 0;
  return n === 0 ? 1 : n;
}

export function useSimBridge(host: RefObject<HTMLDivElement | null>): SimBridge {
  const simRef = useRef<GameSim | null>(null);
  const saverRef = useRef<Autosaver | null>(null);
  const storeRef = useRef<LocalStore | null>(null);
  const rendererRef = useRef<GameRenderer | null>(null);
  const overlayRef = useRef<FloorToolOverlay | null>(null);
  const chromeRef = useRef<ViewChrome>({ left: 0, right: 0, top: 0, bottom: 0 });
  const snapRef = useRef<SimSnapshot | null>(null);
  const pausedRef = useRef(false);
  const speedRef = useRef(1);
  const busyRef = useRef(false);
  const alive = useRef(true);

  const [screen, setScreen] = useState<'boot' | 'title' | 'play'>('boot');
  const [hasSave, setHasSave] = useState(false);
  const [continueError, setContinueError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [snapshot, setSnapshot] = useState<SimSnapshot | null>(null);
  const [paused, setPausedState] = useState(false);
  const [speed, setSpeedState] = useState(1);
  const [commandError, setCommandError] = useState<CommandFailure | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [webglUnavailable, setWebglUnavailable] = useState(false);

  const publish = useCallback((snap: SimSnapshot) => {
    snapRef.current = snap;
    setSnapshot(snap);
    rendererRef.current?.render(snap, 0);
  }, []);

  const reportSaveError = useCallback((err: unknown) => {
    if (!alive.current) return;
    setSaveError(errorMessage(err));
  }, []);

  const ensureStore = useCallback(async (): Promise<LocalStore> => {
    if (storeRef.current) return storeRef.current;
    const store = await getDefaultStore();
    storeRef.current = store;
    return store;
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void getDefaultStore().then(async (store) => {
      if (cancelled) return;
      storeRef.current = store;
      try {
        setHasSave(await store.hasSave());
      } catch (err) {
        setContinueError(errorMessage(err));
        setHasSave(false);
      }
      if (!cancelled) setScreen((current) => (current === 'boot' ? 'title' : current));
    }).catch((err: unknown) => {
      if (cancelled) return;
      setContinueError(errorMessage(err));
      setScreen((current) => (current === 'boot' ? 'title' : current));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const beginPlaying = useCallback((sim: GameSim, saver: Autosaver) => {
    simRef.current = sim;
    saverRef.current = saver;
    pausedRef.current = false;
    speedRef.current = 1;
    setPausedState(false);
    setSpeedState(1);
    setCommandError(null);
    setSaveError(null);
    setContinueError(null);
    publish(sim.getSnapshot());
    setScreen('play');
  }, [publish]);

  const continueGame = useCallback(() => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setContinueError(null);
    void (async () => {
      try {
        const store = await ensureStore();
        const existing = simRef.current;
        const target = existing ?? GameSim.newGame({ seed: 1, layout: 'empty' });
        const saver = existing && saverRef.current
          ? saverRef.current
          : new Autosaver(target, store, { onError: reportSaveError });
        const loaded = await store.loadInto(target);
        if (!alive.current) return;
        if (!loaded) {
          setContinueError('No save found. Start a new game.');
          return;
        }
        saver.resync();
        beginPlaying(target, saver);
      } catch (err) {
        if (!alive.current) return;
        setContinueError(`${errorMessage(err)} The save was left in place.`);
      } finally {
        busyRef.current = false;
        if (alive.current) setBusy(false);
      }
    })();
  }, [beginPlaying, ensureStore, reportSaveError]);

  const newGame = useCallback(() => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setContinueError(null);
    void (async () => {
      try {
        const store = await ensureStore();
        const sim = GameSim.newGame({ seed: freshSeed() });
        await store.replaceGame(sim);
        if (!alive.current) return;
        const saver = new Autosaver(sim, store, { onError: reportSaveError });
        beginPlaying(sim, saver);
      } catch (err) {
        if (!alive.current) return;
        setContinueError(errorMessage(err));
      } finally {
        busyRef.current = false;
        if (alive.current) setBusy(false);
      }
    })();
  }, [beginPlaying, ensureStore, reportSaveError]);

  useEffect(() => {
    if (screen !== 'play') return;
    const el = host.current;
    if (!el) return;
    let renderer: GameRenderer | null = null;
    try {
      renderer = new GameRenderer();
      renderer.setChrome(chromeRef.current);
      renderer.mount(el);
      renderer.setToolOverlay(overlayRef.current);
      rendererRef.current = renderer;
      setWebglUnavailable(false);
    } catch {
      renderer?.dispose();
      renderer = null;
      rendererRef.current = null;
      setWebglUnavailable(true);
    }
    const opening = snapRef.current;
    if (opening && renderer) renderer.render(opening, 0);

    const clock: SimClock = { elapsedMs: 0 };
    let previous = performance.now();
    let lastUi = previous;
    let stopped = false;
    let frame = 0;

    const animate = (now: number) => {
      if (stopped) return;
      const dt = now - previous;
      previous = now;
      const current = snapRef.current;
      const sim = simRef.current;
      const saver = saverRef.current;
      const running = current?.phase === 'service' || current?.phase === 'closing';
      if (!running) clock.elapsedMs = 0;
      const tickMs = current && current.tickHz > 0 ? 1000 / current.tickHz : 1000 / BALANCE.tickHz;
      const { ticks, alpha } = advanceSimClock(clock, dt, {
        paused: !running || pausedRef.current,
        speed: speedRef.current,
        tickMs,
        maxTicks: BALANCE.maxTicksPerFrame,
      });
      if (ticks > 0 && saver && sim && current) {
        saver.step(ticks);
        const next = sim.getSnapshot();
        snapRef.current = next;
        if (next.phase !== current.phase || now - lastUi >= UI_PUSH_MS) {
          lastUi = now;
          setSnapshot(next);
        }
      }
      const drawn = snapRef.current;
      if (drawn && rendererRef.current) rendererRef.current.render(drawn, running ? alpha : 0);
      frame = requestAnimationFrame(animate);
    };
    frame = requestAnimationFrame(animate);

    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      rendererRef.current = null;
      renderer?.dispose();
    };
  }, [screen, host]);

  useEffect(() => {
    if (screen !== 'play') return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement) {
        const tag = target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return;
        if (event.code === 'Space' && tag === 'BUTTON') return;
      }
      if (event.code === 'Space') {
        event.preventDefault();
        setPausedState((current) => {
          const next = !current;
          pausedRef.current = next;
          return next;
        });
        return;
      }
      if (event.key === '1' || event.key === '2' || event.key === '3') {
        const next = BALANCE.speeds[Number(event.key) - 1];
        if (next === undefined) return;
        speedRef.current = next;
        setSpeedState(next);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [screen]);

  const dispatch = useCallback((cmd: SimCommand): CommandResult => {
    const saver = saverRef.current;
    const sim = simRef.current;
    if (!saver || !sim) return { ok: false, reason: 'game is not running' };
    const result = saver.dispatch(cmd);
    if (result.ok) {
      setCommandError(null);
      if (cmd.type === 'open_day' || cmd.type === 'next_day') {
        pausedRef.current = false;
        setPausedState(false);
      }
    } else {
      setCommandError({ reason: result.reason, reasons: result.reasons });
    }
    publish(sim.getSnapshot());
    return result;
  }, [publish]);

  const setPaused = useCallback((next: boolean) => {
    pausedRef.current = next;
    setPausedState(next);
  }, []);

  const setSpeed = useCallback((next: number) => {
    const clamped = clampSpeed(next);
    speedRef.current = clamped;
    setSpeedState(clamped);
  }, []);

  const readSnapshot = useCallback((): SimSnapshot | null => {
    const sim = simRef.current;
    if (!sim) return snapRef.current;
    const snap = sim.getSnapshot();
    snapRef.current = snap;
    setSnapshot(snap);
    return snap;
  }, []);

  const pickTile = useCallback((clientX: number, clientY: number): Tile | null => {
    return rendererRef.current?.pickTile(clientX, clientY) ?? null;
  }, []);

  const resetView = useCallback(() => {
    rendererRef.current?.setView({ pan: { x: 0, y: 0 }, zoom: 1 });
  }, []);

  const setFloorOverlay = useCallback((overlay: FloorToolOverlay | null) => {
    overlayRef.current = overlay;
    rendererRef.current?.setToolOverlay(overlay);
  }, []);

  const setChrome = useCallback((chrome: ViewChrome) => {
    chromeRef.current = chrome;
    rendererRef.current?.setChrome(chrome);
  }, []);

  return {
    screen,
    hasSave,
    continueError,
    busy,
    snapshot,
    paused,
    speed,
    commandError,
    saveError,
    webglUnavailable,
    continueGame,
    newGame,
    dismissCommandError: () => setCommandError(null),
    dismissSaveError: () => setSaveError(null),
    setPaused,
    setSpeed,
    dispatch,
    readSnapshot,
    pickTile,
    resetView,
    setFloorOverlay,
    setChrome,
  };
}
