import {
  AmbientLight, Color, DirectionalLight, MathUtils, Plane, Raycaster, Scene, Vector2, Vector3, WebGLRenderer,
} from 'three';
import type { SimSnapshot } from '../sim/snapshot';
import type { Tile } from '../sim/types';
import { Billboards } from './billboards';
import { IsoCamera, type IsoView } from './isoCamera';
import { SEA_GLASS } from './palette';
import { advancePointerDrag, createPointerDrag, type PointerDrag } from './pointerGesture';
import { RestaurantScene } from './sceneObjects';

export { POINTER_GESTURE_PX } from './pointerGesture';

const FLOOR = new Plane(new Vector3(0, 1, 0), 0);

interface Surface {
  webgl: WebGLRenderer;
  scene: Scene;
  layout: RestaurantScene;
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

  mount(el: HTMLElement): void {
    this.dispose();
    const webgl = new WebGLRenderer({ antialias: true });
    webgl.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    const canvas = webgl.domElement;
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.touchAction = 'none';
    canvas.style.cursor = 'grab';
    canvas.setAttribute('aria-label', 'Isometric restaurant floor');
    canvas.setAttribute('role', 'img');

    const scene = new Scene();
    scene.background = new Color(SEA_GLASS.ground);
    const sunlight = new DirectionalLight(0xfff5de, 1.75);
    sunlight.position.set(-3, 8, 5);
    const layout = new RestaurantScene();
    const actors = new Billboards();
    scene.add(new AmbientLight(0xffffff, 1.35), sunlight, layout.root, actors.root);

    const events = new AbortController();
    const resizeSurface = () => {
      const { width, height } = el.getBoundingClientRect();
      if (!width || !height) return;
      this.iso.resize(width, height);
      webgl.setSize(width, height, false);
      this.draw();
    };
    const resize = new ResizeObserver(resizeSurface);
    this.surface = { webgl, scene, layout, actors, resize, events };
    this.iso.setView({ pan: { x: 0, y: 0 }, zoom: 1 });
    this.iso.fit(1, 1);
    this.bindControls(canvas, events.signal);
    el.append(canvas);
    resize.observe(el);
    resizeSurface();
  }

  /** Alpha is the fraction of the current tick elapsed, in the range 0–1. */
  render(snapshot: SimSnapshot, alpha: number): void {
    const surface = this.surface;
    if (!surface) return;
    const site = snapshot.empire.restaurants[snapshot.empire.activeRestaurantId];
    const grid = site?.grid;
    if (surface.layout.sync(site)) {
      this.iso.fit(grid?.width || 1, grid?.height || 1);
      this.gridSize = grid && { width: grid.width, height: grid.height };
    }
    surface.actors.sync(snapshot, site, surface.layout, this.iso.camera, MathUtils.clamp(alpha, 0, 1));
    this.draw();
  }

  setView(view: IsoView): void {
    this.iso.setView(view);
    this.draw();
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
    this.pointers.clear();
    this.drags.clear();
    surface.events.abort();
    surface.resize.disconnect();
    surface.layout.dispose();
    surface.actors.dispose();
    surface.webgl.dispose();
    surface.webgl.forceContextLoss();
    surface.webgl.domElement.remove();
  }

  private draw(): void {
    const surface = this.surface;
    if (surface) surface.webgl.render(surface.scene, this.iso.camera);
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
      if (!point || !drag) return;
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
        this.draw();
        return;
      }
      if (step.dx === 0 && step.dy === 0) return;
      this.iso.drag(step.dx, step.dy);
      this.draw();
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
