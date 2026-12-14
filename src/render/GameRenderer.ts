import {
  AmbientLight, CanvasTexture, Color, DirectionalLight, MathUtils, NearestFilter,
  Plane, Raycaster, RepeatWrapping, Scene, SRGBColorSpace, Vector2, Vector3, WebGLRenderer,
} from 'three';
import type { SimSnapshot } from '../sim/snapshot';
import type { Tile } from '../sim/types';
import { Billboards } from './billboards';
import type { FloorToolOverlay } from './floorState';
import { FloorVisuals } from './floorVisuals';
import { IsoCamera, type IsoView, type ViewChrome } from './isoCamera';
import { SEA_GLASS } from './palette';
import { advancePointerDrag, createPointerDrag, type PointerDrag } from './pointerGesture';
import { RestaurantScene } from './sceneObjects';

export { POINTER_GESTURE_PX } from './pointerGesture';
export type { FloorToolOverlay } from './floorState';

const FLOOR = new Plane(new Vector3(0, 1, 0), 0);
const PIXEL_SCALE = 0.5;
const MIN_LOGICAL_DIM = 320;
const MAX_LOGICAL_DIM = 1024;
const PAPER_TILE_SIZE = 128;

/** Computes a crisp ~0.5x CSS pixel-art backing scale clamped sensibly for small/4K viewports. */
function computePixelScale(width: number, height: number): number {
  const longest = Math.max(width, height, 1);
  const minScale = Math.min(1, MIN_LOGICAL_DIM / longest);
  const maxScale = Math.min(1, MAX_LOGICAL_DIM / longest);
  return MathUtils.clamp(PIXEL_SCALE, minScale, Math.max(minScale, maxScale));
}

/**
 * Builds Picture P's tiled `#dfefec` sea-glass paper backdrop with deterministic
 * `#d5e8e4` 1x1 / 2x1 paper-grain flecks (same LCG rhythm as art-style-samples-codex-chibi.html).
 */
function createPaperGrainTexture(): CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = PAPER_TILE_SIZE;
  canvas.height = PAPER_TILE_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = SEA_GLASS.ground;
  ctx.fillRect(0, 0, PAPER_TILE_SIZE, PAPER_TILE_SIZE);

  let seed = 48271;
  const noise = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };

  ctx.fillStyle = SEA_GLASS.grain;
  // Density matches 600 flecks over 286x180 in the Picture P reference (~1.2% coverage).
  const fleckCount = 210;
  for (let i = 0; i < fleckCount; i++) {
    const x = Math.floor(noise() * PAPER_TILE_SIZE);
    const y = Math.floor(noise() * PAPER_TILE_SIZE);
    const w = i % 5 === 0 ? 2 : 1;
    ctx.fillRect(x, y, 1, 1);
    if (w === 2) ctx.fillRect((x + 1) % PAPER_TILE_SIZE, y, 1, 1);
  }

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.generateMipmaps = false;
  texture.minFilter = NearestFilter;
  texture.magFilter = NearestFilter;
  texture.needsUpdate = true;
  return texture;
}

interface Surface {
  webgl: WebGLRenderer;
  scene: Scene;
  paperBg: CanvasTexture | null;
  layout: RestaurantScene;
  floor: FloorVisuals;
  actors: Billboards;
  resize: ResizeObserver;
  events: AbortController;
}

export class GameRenderer {
  private readonly iso = new IsoCamera();
  private readonly raycaster = new Raycaster();
  private readonly ndc = new Vector2();
  private readonly hit = new Vector3();
  private readonly pointers = new Map<number, Vector2>();
  private readonly drags = new Map<number, PointerDrag>();
  private surface: Surface | undefined;
  private gridSize: { width: number; height: number } | undefined;
  private hoveredTile: Tile | null = null;
  private overlay: FloorToolOverlay | null = null;
  private lastSnapshot: SimSnapshot | undefined;
  private lastAlpha = 0;

  mount(el: HTMLElement): void {
    this.dispose();
    // Crisp pixel-art WebGL pass: no MSAA, integer logical backing buffer upscaled with pixelated CSS.
    const webgl = new WebGLRenderer({ antialias: false });
    webgl.setPixelRatio(1);
    const canvas = webgl.domElement;
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.imageRendering = 'pixelated';
    canvas.style.backgroundColor = SEA_GLASS.ground;
    canvas.style.touchAction = 'none';
    canvas.style.cursor = 'grab';
    canvas.setAttribute('aria-label', 'Isometric restaurant floor');
    canvas.setAttribute('role', 'img');

    const scene = new Scene();
    const paperBg = createPaperGrainTexture();
    scene.background = paperBg ?? new Color(SEA_GLASS.ground);

    // Picture P 3-step isometric lighting: warm sunlit top (~100%), mid left/front (~78%), cool sea-glass side (~60%).
    const ambient = new AmbientLight(0xdff0ed, 0.56);
    const sunlight = new DirectionalLight(0xfff4d8, 1.82);
    sunlight.position.set(-3.4, 8.2, 4.6);
    const bounce = new DirectionalLight(0xbcdbd8, 0.28);
    bounce.position.set(6.5, 2.5, -4.5);

    const layout = new RestaurantScene();
    const floor = new FloorVisuals();
    const actors = new Billboards();
    scene.add(ambient, sunlight, bounce, layout.root, floor.root, actors.root);

    const events = new AbortController();
    const resizeSurface = () => {
      const { width, height } = el.getBoundingClientRect();
      if (!width || !height) return;
      // IsoCamera uses CSS pixels so HUD chrome insets and pointer raycasting stay 100% accurate.
      this.iso.resize(width, height);
      const scale = computePixelScale(width, height);
      const bufW = Math.max(1, Math.round(width * scale));
      const bufH = Math.max(1, Math.round(height * scale));
      webgl.setSize(bufW, bufH, false);
      if (paperBg) {
        paperBg.repeat.set(bufW / PAPER_TILE_SIZE, bufH / PAPER_TILE_SIZE);
      }
      this.draw();
    };
    const resize = new ResizeObserver(resizeSurface);
    this.surface = { webgl, scene, paperBg, layout, floor, actors, resize, events };
    this.iso.setView({ pan: { x: 0, y: 0 }, zoom: 1 });
    this.iso.fit(1, 1);
    this.bindControls(canvas, events.signal);
    el.append(canvas);
    resize.observe(el);
    resizeSurface();
  }

  /** Updates selection / active floor-tool state for tile highlights and placement ghost. */
  setToolOverlay(overlay: FloorToolOverlay | null): void {
    this.overlay = overlay;
    if (this.lastSnapshot) this.render(this.lastSnapshot, this.lastAlpha);
  }

  /** Alpha is the fraction of the current tick elapsed, in the range 0–1. */
  render(snapshot: SimSnapshot, alpha: number): void {
    const surface = this.surface;
    if (!surface) return;
    this.lastSnapshot = snapshot;
    this.lastAlpha = MathUtils.clamp(alpha, 0, 1);
    const site = snapshot.empire.restaurants[snapshot.empire.activeRestaurantId];
    const grid = site?.grid;
    if (surface.layout.sync(site)) {
      this.iso.fit(grid?.width || 1, grid?.height || 1);
      this.gridSize = grid && { width: grid.width, height: grid.height };
    }
    surface.floor.sync(snapshot, site, this.iso.camera, this.lastAlpha, this.overlay, this.hoveredTile);
    surface.actors.sync(snapshot, site, this.iso.camera, this.lastAlpha);
    this.draw();
  }

  setView(view: IsoView): void {
    this.iso.setView(view);
    this.draw();
  }

  /** Fit the floor into the gap left by the HUD. Safe to call before mount. */
  setChrome(chrome: ViewChrome): void {
    this.iso.setChrome(chrome);
    if (this.surface) this.draw();
  }

  /** Browser client coordinates in, active-grid tile out. Furniture does not intercept the ray. */
  pickTile(clientX: number, clientY: number): Tile | null {
    const canvas = this.surface?.webgl.domElement;
    const grid = this.gridSize;
    if (!canvas || !grid) return null;
    const { left, top, width, height } = canvas.getBoundingClientRect();
    const u = (clientX - left) / width;
    const v = (clientY - top) / height;
    if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return null;
    this.raycaster.setFromCamera(this.ndc.set(2 * u - 1, 1 - 2 * v), this.iso.camera);
    if (!this.raycaster.ray.intersectPlane(FLOOR, this.hit)) return null;
    const x = Math.floor(this.hit.x);
    const y = Math.floor(this.hit.z);
    return x >= 0 && x < grid.width && y >= 0 && y < grid.height ? { x, y } : null;
  }

  dispose(): void {
    const surface = this.surface;
    if (!surface) return;
    this.surface = undefined;
    this.gridSize = undefined;
    this.hoveredTile = null;
    this.lastSnapshot = undefined;
    this.pointers.clear();
    this.drags.clear();
    surface.events.abort();
    surface.resize.disconnect();
    surface.paperBg?.dispose();
    surface.layout.dispose();
    surface.floor.dispose();
    surface.actors.dispose();
    surface.webgl.dispose();
    surface.webgl.forceContextLoss();
    surface.webgl.domElement.remove();
  }

  private draw(): void {
    const surface = this.surface;
    if (surface) surface.webgl.render(surface.scene, this.iso.camera);
  }

  private setHover(next: Tile | null): void {
    const prev = this.hoveredTile;
    if (prev?.x === next?.x && prev?.y === next?.y) return;
    this.hoveredTile = next;
    if (this.lastSnapshot) this.render(this.lastSnapshot, this.lastAlpha);
  }

  private bindControls(canvas: HTMLCanvasElement, signal: AbortSignal): void {
    canvas.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || this.pointers.size >= 2) return;
      this.pointers.set(event.pointerId, new Vector2(event.clientX, event.clientY));
      this.drags.set(event.pointerId, createPointerDrag(event.clientX, event.clientY));
      canvas.setPointerCapture(event.pointerId);
      canvas.style.cursor = 'grabbing';
    }, { signal });

    canvas.addEventListener('pointermove', (event) => {
      const point = this.pointers.get(event.pointerId);
      const drag = this.drags.get(event.pointerId);
      if (!point || !drag) {
        if (event.pointerType === 'mouse' || event.pointerType === 'pen') {
          this.setHover(this.pickTile(event.clientX, event.clientY));
        }
        return;
      }
      const dx = event.clientX - point.x;
      const dy = event.clientY - point.y;
      let other: Vector2 | undefined;
      for (const [id, center] of this.pointers) {
        if (id !== event.pointerId) other = center;
      }
      const previousDistance = other ? point.distanceTo(other) : 0;
      const step = advancePointerDrag(drag, event.clientX, event.clientY);
      this.drags.set(event.pointerId, step.drag);
      point.set(event.clientX, event.clientY);
      if (other) {
        const factor = previousDistance > 1 ? point.distanceTo(other) / previousDistance : 1;
        this.iso.drag(dx / 2, dy / 2, factor);
        this.setHover(null);
        this.draw();
        return;
      }
      if (step.dx === 0 && step.dy === 0) return;
      this.setHover(null);
      this.iso.drag(step.dx, step.dy);
      this.draw();
    }, { signal });

    canvas.addEventListener('pointerleave', () => {
      if (!this.pointers.size) this.setHover(null);
    }, { signal });

    const endPointer = (event: PointerEvent) => {
      this.pointers.delete(event.pointerId);
      this.drags.delete(event.pointerId);
      if (!this.pointers.size) canvas.style.cursor = 'grab';
    };
    canvas.addEventListener('pointerup', endPointer, { signal });
    canvas.addEventListener('pointercancel', endPointer, { signal });
    canvas.addEventListener('lostpointercapture', endPointer, { signal });

    canvas.addEventListener('wheel', (event) => {
      event.preventDefault();
      const scale = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? canvas.clientHeight : 1;
      const delta = MathUtils.clamp(event.deltaY * scale, -300, 300);
      this.iso.drag(0, 0, Math.exp(-delta * 0.002));
      this.draw();
    }, { passive: false, signal });
  }
}
