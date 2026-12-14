import {
  BoxGeometry, CanvasTexture, DoubleSide, EdgesGeometry, Group, InstancedMesh,
  LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, MeshLambertMaterial,
  NearestFilter, Object3D, PlaneGeometry, SRGBColorSpace,
} from 'three';
import { CATALOG } from '../config/catalog';
import type { RestaurantState } from '../empire/types';
import { tileKey, type GridState } from '../sim/grid';
import { footprintSize, footprintTilesOf, isTableKind, type PlacedObject } from '../sim/layout';
import type { Tile } from '../sim/types';
import { SEA_GLASS } from './palette';

const NEIGHBORS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
const WALL_HEIGHT = 1.44;
const WALL_THICK = 0.18;
/** World-space outset so shared cube edges sit just outside the shaded faces. */
const OUTLINE = 0.012;

const LEAF_ROWS = [
  '......l.......',
  '..l...LL..l...',
  '..LL..LL.LL...',
  '...LL.LLLLL...',
  '....L.LLLL....',
  'll...LLL....l.',
  '.LLLLLLLLLLLL.',
  '...LLLLLLLL...',
  '.....LLLL.....',
  '......LL......',
  '......L.......',
] as const;

/** Soft radial contact shadow texture shared by furniture and characters. */
export function createContactShadowTexture(): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not draw contact shadow texture');
  const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
  grad.addColorStop(0, 'rgba(38, 56, 58, 0.38)');
  grad.addColorStop(0.55, 'rgba(38, 56, 58, 0.22)');
  grad.addColorStop(1, 'rgba(38, 56, 58, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

function pixelTexture(width: number, height: number, paint: (ctx: CanvasRenderingContext2D) => void): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not draw scene texture');
  ctx.imageSmoothingEnabled = false;
  paint(ctx);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.magFilter = NearestFilter;
  texture.minFilter = NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/** Warm dining tile: seam border, fleck streak, and a few hand-placed specks. */
function paintDiningTile(ctx: CanvasRenderingContext2D, base: string, variant: number): void {
  const size = 16;
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = SEA_GLASS.seam;
  ctx.fillRect(0, 0, size, 1);
  ctx.fillRect(0, size - 1, size, 1);
  ctx.fillRect(0, 0, 1, size);
  ctx.fillRect(size - 1, 0, 1, size);
  ctx.fillStyle = SEA_GLASS.fleck;
  ctx.fillRect(2, 2 + variant, 8, 1);
  const specks: readonly (readonly [number, number])[] = [
    [4, 6], [11, 4], [7, 9], [3, 12], [13, 8], [6, 14], [10, 11], [8, 7],
  ];
  for (let i = 0; i < specks.length; i++) {
    const speck = specks[(i + variant * 3) % specks.length] ?? specks[0]!;
    ctx.fillRect(speck[0], speck[1], i % 4 === 0 ? 2 : 1, 1);
  }
}

/** One kitchen glaze with the other glaze as grout, so neighbours alternate. */
function paintKitchenTile(ctx: CanvasRenderingContext2D, base: string, alt: string): void {
  const size = 16;
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = alt;
  ctx.fillRect(1, 1, size - 2, 1);
  ctx.fillRect(1, size - 2, size - 2, 1);
  ctx.fillRect(1, 1, 1, size - 2);
  ctx.fillRect(size - 2, 1, 1, size - 2);
  ctx.fillRect(3, 4, 6, 1);
  ctx.fillStyle = SEA_GLASS.fleck;
  ctx.fillRect(5, 8, 1, 1);
  ctx.fillRect(11, 6, 1, 1);
  ctx.fillRect(8, 12, 2, 1);
}

function paintWainscot(ctx: CanvasRenderingContext2D): void {
  ctx.fillStyle = SEA_GLASS.wall[2];
  ctx.fillRect(0, 0, 32, 24);
  ctx.fillStyle = SEA_GLASS.wall[1];
  for (let x = 1; x < 32; x += 5) ctx.fillRect(x, 1, 1, 22);
  ctx.fillStyle = SEA_GLASS.wall[0];
  ctx.fillRect(0, 0, 32, 1);
  ctx.fillRect(0, 23, 32, 1);
  ctx.fillStyle = SEA_GLASS.fleck;
  ctx.fillRect(3, 6, 1, 1);
  ctx.fillRect(14, 16, 1, 1);
  ctx.fillRect(24, 9, 1, 1);
}

/** Running-bond subway tiles: wall[1] biscuits, wall[2] grout. */
function paintBacksplash(ctx: CanvasRenderingContext2D): void {
  ctx.fillStyle = SEA_GLASS.wall[2];
  ctx.fillRect(0, 0, 36, 20);
  ctx.fillStyle = SEA_GLASS.wall[1];
  for (let x = 1; x < 36; x += 9) ctx.fillRect(x, 1, Math.min(8, 35 - x), 8);
  ctx.fillRect(0, 11, 4, 8);
  for (let x = 5; x < 36; x += 9) ctx.fillRect(x, 11, Math.min(8, 35 - x), 8);
  ctx.fillStyle = SEA_GLASS.fleck;
  ctx.fillRect(4, 3, 1, 1);
  ctx.fillRect(16, 6, 1, 1);
  ctx.fillRect(23, 14, 1, 1);
  ctx.fillRect(31, 4, 2, 1);
}

function paintLeaves(ctx: CanvasRenderingContext2D): void {
  const scale = 4;
  ctx.clearRect(0, 0, LEAF_ROWS[0].length * scale, LEAF_ROWS.length * scale);
  LEAF_ROWS.forEach((row, y) => {
    [...row].forEach((symbol, x) => {
      if (symbol === '.') return;
      ctx.fillStyle = symbol === 'L' ? SEA_GLASS.leaf[0] : SEA_GLASS.leaf[1];
      ctx.fillRect(x * scale, y * scale, scale, scale);
    });
  });
}

/** The grid stores barriers and footprints but has no explicit zone layer. */
function kitchenTiles(grid: GridState, objects: readonly PlacedObject[]): Uint8Array {
  const zones = new Uint8Array(grid.width * grid.height);
  const queue: Tile[] = [];
  function visit(x: number, y: number, zone: number): void {
    if (x < 0 || x >= grid.width || y < 0 || y >= grid.height) return;
    const index = y * grid.width + x;
    if (zones[index] || grid.blockedTerrain[tileKey({ x, y })]) return;
    zones[index] = zone;
    queue.push({ x, y });
  }

  // Closest single-zone footprint by walking distance through the terrain.
  // Mixed-use pieces (including the pass) do not seed a zone.
  for (const dining of [true, false]) {
    for (const object of objects) {
      const allowed = CATALOG[object.kind].zones;
      if (allowed.includes('dining') !== dining || (dining && allowed.length > 1)) continue;
      for (const { x, y } of footprintTilesOf(object)) visit(x, y, dining ? 1 : 2);
    }
  }
  for (const { x, y } of queue) {
    const zone = zones[y * grid.width + x]!;
    for (const [dx, dy] of NEIGHBORS) visit(x + dx, y + dy, zone);
  }
  return zones;
}

/** Lays out static scene meshes once per distinct snapshot layout. */
export class RestaurantScene {
  readonly root = new Group();
  private readonly cube = new BoxGeometry(1, 1, 1);
  private readonly edgesGeo = new EdgesGeometry(this.cube);
  private readonly ink = new LineBasicMaterial({ color: SEA_GLASS.line });
  private readonly shadowPlane = new PlaneGeometry(1, 1);
  private readonly decal = new PlaneGeometry(1, 1);
  private readonly shadowTex = createContactShadowTexture();
  private readonly shadowMat = new MeshBasicMaterial({
    map: this.shadowTex,
    transparent: true,
    depthWrite: false,
  });
  private readonly materials = new Map<string, MeshLambertMaterial>();
  private readonly flats = new Map<string, MeshBasicMaterial>();
  private readonly textures: CanvasTexture[] = [];
  private leafMat: MeshBasicMaterial | undefined;
  private tiles: InstancedMesh[] = [];
  private layoutKey: string | undefined;

  sync(site: Readonly<RestaurantState> | undefined): boolean {
    const grid = site?.grid;
    const objects = Object.values(site?.objects ?? {});
    const walls = Object.keys(grid?.blockedTerrain ?? {});
    const key = JSON.stringify([site?.id, grid?.width, grid?.height, walls, objects]);
    if (key === this.layoutKey) return false;
    this.layoutKey = key;
    this.clear();
    if (!grid?.width || !grid.height) return true;

    const { width, height } = grid;
    const zones = kitchenTiles(grid, objects);
    // Haze skirt, then the Picture P plinth: wall[2] sides, seam top, ink edge.
    this.box(this.root, width / 2, -0.46, height / 2, width + 0.9, 0.12, height + 0.9, SEA_GLASS.haze);
    this.box(this.root, width / 2, -0.22, height / 2, width + 0.24, 0.38, height + 0.24, SEA_GLASS.wall[2], true);
    this.box(this.root, width / 2, -0.09, height / 2, width, 0.14, height, SEA_GLASS.seam, true);
    this.layTiles(width, height, zones);
    this.perimeterWalls(width, height, zones, objects);

    for (const wall of walls) {
      const [x = 0, y = 0] = wall.split(',').map(Number);
      this.shadow(this.root, x + 0.5, y + 0.5, 1.04, 0.52);
      this.box(this.root, x + 0.5, 0.22, y + 0.5, 1, 0.44, 0.28, SEA_GLASS.wall[0], true);
      this.box(this.root, x + 0.5, 0.4, y + 0.5, 0.94, 0.045, 0.31, SEA_GLASS.wall[1]);
      this.box(this.root, x + 0.5, 0.5, y + 0.5, 1, 0.06, 0.32, SEA_GLASS.wall[2]);
      this.box(this.root, x + 0.5, 0.2, y + 0.66, 0.028, 0.28, 0.02, SEA_GLASS.wall[1]);
    }
    for (const object of objects) this.furniture(object, width, height);

    return true;
  }

  dispose(): void {
    this.clear();
    this.cube.dispose();
    this.edgesGeo.dispose();
    this.ink.dispose();
    this.shadowPlane.dispose();
    this.decal.dispose();
    this.shadowMat.dispose();
    this.shadowTex.dispose();
    this.leafMat?.dispose();
    this.leafMat = undefined;
    for (const material of this.materials.values()) material.dispose();
    this.materials.clear();
    for (const material of this.flats.values()) material.dispose();
    this.flats.clear();
    for (const texture of this.textures) texture.dispose();
    this.textures.length = 0;
  }

  private clear(): void {
    for (const mesh of this.tiles) mesh.dispose();
    this.tiles = [];
    this.root.clear();
  }

  private material(color: string): MeshLambertMaterial {
    let material = this.materials.get(color);
    if (!material) {
      material = new MeshLambertMaterial({ color });
      this.materials.set(color, material);
    }
    return material;
  }

  private flatMaterial(color: string): MeshBasicMaterial {
    let material = this.flats.get(color);
    if (!material) {
      material = new MeshBasicMaterial({ color });
      this.flats.set(color, material);
    }
    return material;
  }

  private mappedMaterial(kind: 'wainscot' | 'backsplash' | `dining-${number}` | `kitchen-${number}`): MeshLambertMaterial {
    const existing = this.materials.get(kind);
    if (existing) return existing;
    const texture = this.sceneTexture(kind);
    this.textures.push(texture);
    const material = new MeshLambertMaterial({ map: texture });
    this.materials.set(kind, material);
    return material;
  }

  private sceneTexture(kind: 'wainscot' | 'backsplash' | `dining-${number}` | `kitchen-${number}`): CanvasTexture {
    if (kind === 'wainscot') return pixelTexture(32, 24, paintWainscot);
    if (kind === 'backsplash') return pixelTexture(36, 20, paintBacksplash);
    if (kind.startsWith('dining-')) {
      const variant = Number(kind.slice('dining-'.length));
      const base = SEA_GLASS.floor[variant] ?? SEA_GLASS.floor[0];
      return pixelTexture(16, 16, (ctx) => paintDiningTile(ctx, base, variant));
    }
    const variant = Number(kind.slice('kitchen-'.length));
    const base = SEA_GLASS.kitchen[variant] ?? SEA_GLASS.kitchen[0];
    const alt = SEA_GLASS.kitchen[variant === 0 ? 1 : 0] ?? SEA_GLASS.kitchen[1];
    return pixelTexture(16, 16, (ctx) => paintKitchenTile(ctx, base, alt));
  }

  private leafMaterial(): MeshBasicMaterial {
    if (this.leafMat) return this.leafMat;
    const texture = pixelTexture(LEAF_ROWS[0].length * 4, LEAF_ROWS.length * 4, paintLeaves);
    this.textures.push(texture);
    this.leafMat = new MeshBasicMaterial({
      map: texture,
      alphaTest: 0.5,
      side: DoubleSide,
    });
    return this.leafMat;
  }

  private box(
    parent: Group, x: number, y: number, z: number,
    w: number, h: number, d: number, color: string, ink = false,
  ): void {
    const mesh = new Mesh(this.cube, this.material(color));
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    parent.add(mesh);
    if (ink) this.outline(parent, x, y, z, w, h, d);
  }

  private flatBox(
    parent: Group, x: number, y: number, z: number,
    w: number, h: number, d: number, color: string,
  ): void {
    const mesh = new Mesh(this.cube, this.flatMaterial(color));
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    parent.add(mesh);
  }

  private mappedBox(
    parent: Group, x: number, y: number, z: number,
    w: number, h: number, d: number,
    kind: 'wainscot' | 'backsplash', ink = false,
  ): void {
    const mesh = new Mesh(this.cube, this.mappedMaterial(kind));
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    parent.add(mesh);
    if (ink) this.outline(parent, x, y, z, w, h, d);
  }

  private outline(parent: Group, x: number, y: number, z: number, w: number, h: number, d: number): void {
    const lines = new LineSegments(this.edgesGeo, this.ink);
    lines.position.set(x, y, z);
    lines.scale.set(w + OUTLINE, h + OUTLINE, d + OUTLINE);
    lines.renderOrder = 2;
    parent.add(lines);
  }

  private shadow(parent: Group, x: number, z: number, w: number, d: number): void {
    const mesh = new Mesh(this.shadowPlane, this.shadowMat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(x, 0.004, z);
    mesh.scale.set(w, d, 1);
    parent.add(mesh);
  }

  private layTiles(width: number, height: number, zones: Uint8Array): void {
    const buckets = new Map<string, number[]>();
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const kitchen = zones[y * width + x] === 2;
        const variant = kitchen ? (x + y) % 2 : (x * 7 + y * 5) % 3;
        const key = kitchen ? `kitchen-${variant}` : `dining-${variant}`;
        const cells = buckets.get(key);
        if (cells) cells.push(y * width + x);
        else buckets.set(key, [y * width + x]);
      }
    }

    const tile = new Object3D();
    tile.scale.set(0.96, 0.08, 0.96);
    for (const [key, cells] of buckets) {
      const mesh = new InstancedMesh(this.cube, this.mappedMaterial(key as `dining-${number}` | `kitchen-${number}`), cells.length);
      for (let i = 0; i < cells.length; i++) {
        const index = cells[i] ?? 0;
        tile.position.set((index % width) + 0.5, -0.04, Math.floor(index / width) + 0.5);
        tile.updateMatrix();
        mesh.setMatrixAt(i, tile.matrix);
      }
      this.tiles.push(mesh);
      this.root.add(mesh);
    }
  }

  /**
   * Cutaway back (z = 0) and left (x = 0) perimeter walls that frame the
   * diorama without occluding the floor from the (+1, +1, +1) isometric camera.
   */
  private perimeterWalls(width: number, height: number, zones: Uint8Array, objects: readonly PlacedObject[]): void {
    const openNorth = new Set<number>();
    const openWest = new Set<number>();
    for (const obj of objects) {
      if (obj.kind !== 'entrance') continue;
      if (obj.origin.y === 0) openNorth.add(obj.origin.x);
      if (obj.origin.x === 0) openWest.add(obj.origin.y);
    }

    this.box(this.root, -WALL_THICK / 2, WALL_HEIGHT / 2, -WALL_THICK / 2, WALL_THICK, WALL_HEIGHT, WALL_THICK, SEA_GLASS.wall[1], true);
    this.box(this.root, -WALL_THICK / 2, WALL_HEIGHT + 0.03, -WALL_THICK / 2, WALL_THICK + 0.04, 0.06, WALL_THICK + 0.04, SEA_GLASS.frame);

    for (let x = 0; x < width; x++) {
      if (openNorth.has(x)) continue;
      this.wallSegment(x + 0.5, -WALL_THICK / 2, 1, WALL_THICK, SEA_GLASS.wall[0], SEA_GLASS.wall[1], 'south');
    }
    for (let z = 0; z < height; z++) {
      if (openWest.has(z)) continue;
      this.wallSegment(-WALL_THICK / 2, z + 0.5, WALL_THICK, 1, SEA_GLASS.wall[1], SEA_GLASS.wall[0], 'east');
    }

    this.diningWindow(height, width, zones, openWest);
    this.kitchenDressing(width, zones, objects);
  }

  /** Wainscot with vertical slats, chair rail, upper wall, and cap. */
  private wallSegment(
    cx: number, cz: number, sx: number, sz: number,
    upper: string, rail: string, face: 'south' | 'east',
  ): void {
    this.box(this.root, cx, 0.05, cz, sx, 0.1, sz, SEA_GLASS.wall[2]);
    this.mappedBox(this.root, cx, 0.26, cz, sx, 0.32, sz, 'wainscot', true);
    this.box(this.root, cx, 0.45, cz, sx, 0.06, sz, rail);
    this.box(this.root, cx, 0.96, cz, sx, 0.96, sz, upper, true);
    this.box(this.root, cx, WALL_HEIGHT + 0.03, cz, sx + 0.02, 0.06, sz + 0.02, SEA_GLASS.frame);

    if (face === 'south') {
      const z = cz + sz / 2 + 0.012;
      this.box(this.root, cx, 0.45, z, sx, 0.045, 0.028, rail);
      this.box(this.root, cx - sx * 0.28, 0.26, z, 0.028, 0.28, 0.016, SEA_GLASS.wall[1]);
      this.box(this.root, cx + sx * 0.12, 0.26, z, 0.028, 0.28, 0.016, SEA_GLASS.wall[1]);
      return;
    }
    const x = cx + sx / 2 + 0.012;
    this.box(this.root, x, 0.45, cz, 0.028, 0.045, sz, rail);
    this.box(this.root, x, 0.26, cz - sz * 0.28, 0.016, 0.28, 0.028, SEA_GLASS.wall[1]);
    this.box(this.root, x, 0.26, cz + sz * 0.12, 0.016, 0.28, 0.028, SEA_GLASS.wall[1]);
  }

  private diningWindow(height: number, width: number, zones: Uint8Array, openWest: ReadonlySet<number>): void {
    let bestFrom = 0;
    let bestTo = 0;
    let runFrom = -1;
    const close = (end: number) => {
      if (runFrom < 0) return;
      if (end - runFrom > bestTo - bestFrom) {
        bestFrom = runFrom;
        bestTo = end;
      }
      runFrom = -1;
    };
    for (let z = 0; z < height; z++) {
      if (zones[z * width] === 1 && !openWest.has(z)) {
        if (runFrom < 0) runFrom = z;
      } else {
        close(z);
      }
    }
    close(height);
    const span = bestTo - bestFrom;
    if (span < 2) return;

    const length = Math.min(2.35, span - 0.8);
    const z = bestFrom + span / 2;
    const y = 0.96;
    const winH = 0.64;
    const x = 0.04;
    // Sky, distant hills, and sun sit inside a #658b83 frame. Flat shading keeps
    // the glazing bright on the shaded cutaway wall.
    this.flatBox(this.root, x, y, z, 0.02, winH - 0.12, length - 0.14, SEA_GLASS.sky);
    this.flatBox(this.root, x + 0.008, y - winH * 0.2, z, 0.018, winH * 0.26, length - 0.2, SEA_GLASS.view);
    this.flatBox(this.root, x + 0.012, y - winH * 0.1, z - length * 0.22, 0.016, winH * 0.16, length * 0.26, SEA_GLASS.view);
    this.flatBox(this.root, x + 0.012, y - winH * 0.12, z + length * 0.22, 0.016, winH * 0.14, length * 0.22, SEA_GLASS.view);
    this.flatBox(this.root, x + 0.016, y + winH * 0.16, z - length * 0.1, 0.014, 0.12, 0.12, SEA_GLASS.sun);
    this.box(this.root, x + 0.02, y, z, 0.03, winH - 0.08, 0.04, SEA_GLASS.frame);
    this.box(this.root, x + 0.02, y + 0.03, z, 0.03, 0.04, length - 0.18, SEA_GLASS.frame);
    const trim = 0.07;
    this.box(this.root, x, y + winH / 2, z, 0.06, trim, length, SEA_GLASS.frame);
    this.box(this.root, x, y - winH / 2, z, 0.06, trim, length, SEA_GLASS.frame);
    this.box(this.root, x, y, z - length / 2, 0.06, winH, trim, SEA_GLASS.frame);
    this.box(this.root, x, y, z + length / 2, 0.06, winH, trim, SEA_GLASS.frame);
    this.box(this.root, x + 0.05, y - winH / 2 - 0.02, z, 0.14, 0.07, length + 0.16, SEA_GLASS.highlight, true);

    const beside = (s: number) => s > 0.45 && s < height - 0.45
      && Math.abs(s - z) > length / 2 + 0.28
      && !openWest.has(Math.floor(s));
    const side = z + length / 2 + 0.55;
    const other = z - length / 2 - 0.55;
    if (beside(side)) this.sconce(side);
    else if (beside(other)) this.sconce(other);
  }

  private sconce(z: number): void {
    const x = 0.06;
    this.box(this.root, x, 1.06, z, 0.04, 0.2, 0.045, SEA_GLASS.frame);
    this.box(this.root, x + 0.045, 1.14, z, 0.09, 0.035, 0.08, SEA_GLASS.frame);
    this.box(this.root, x + 0.075, 1.08, z, 0.07, 0.055, 0.16, SEA_GLASS.highlight);
    this.flatBox(this.root, x + 0.075, 1.02, z, 0.05, 0.04, 0.13, SEA_GLASS.cream);
    this.box(this.root, x + 0.065, 0.99, z, 0.045, 0.025, 0.15, SEA_GLASS.frame);
  }

  private kitchenDressing(width: number, zones: Uint8Array, objects: readonly PlacedObject[]): void {
    const kitchen: number[] = [];
    for (let x = 0; x < width; x++) if (zones[x] === 2) kitchen.push(x);
    if (kitchen.length === 0) return;

    for (const x of kitchen) {
      this.mappedBox(this.root, x + 0.5, 0.84, 0.02, 0.96, 0.46, 0.028, 'backsplash');
    }

    const againstWall = objects.filter((object) => object.kind === 'cooker' && object.origin.y === 0);
    const hoods = againstWall.length > 0
      ? againstWall.map((object) => object.origin.x + 0.5)
      : [(kitchen[Math.floor(kitchen.length / 2)] ?? 0) + 0.5];
    for (const x of hoods) this.rangeHood(x);

    const mid = hoods[Math.floor(hoods.length / 2)] ?? hoods[0] ?? 0;
    const min = (kitchen[0] ?? 0) + 0.15;
    const max = (kitchen[kitchen.length - 1] ?? 0) + 0.85;
    this.wallShelf(mid - 1.9, min, max, hoods, true);
    this.wallShelf(mid + 1.9, min, max, hoods, false);
  }

  private rangeHood(x: number): void {
    this.box(this.root, x, 1.02, 0.2, 1.42, 0.16, 0.4, SEA_GLASS.metal[0], true);
    this.box(this.root, x, 0.93, 0.24, 1.2, 0.035, 0.28, SEA_GLASS.line);
    this.box(this.root, x, 1.08, 0.22, 1.08, 0.04, 0.1, SEA_GLASS.metal[2]);
    this.box(this.root, x, 1.24, 0.06, 0.52, 0.28, 0.2, SEA_GLASS.metal[1], true);
  }

  private wallShelf(x: number, min: number, max: number, hoods: readonly number[], jars: boolean): void {
    const half = 0.58;
    if (x - half < min || x + half > max) return;
    if (hoods.some((hood) => Math.abs(hood - x) < 1.5)) return;
    const z = 0.05;
    this.box(this.root, x, 1.0, z, 1.16, 0.06, 0.16, SEA_GLASS.wood[1], true);
    this.box(this.root, x, 0.97, z, 1.1, 0.025, 0.12, SEA_GLASS.wood[0]);
    this.box(this.root, x - 0.42, 0.92, 0.03, 0.05, 0.12, 0.07, SEA_GLASS.wood[2]);
    this.box(this.root, x + 0.42, 0.92, 0.03, 0.05, 0.12, 0.07, SEA_GLASS.wood[2]);
    if (jars) {
      const bodies = [SEA_GLASS.cream, SEA_GLASS.fabric[0], SEA_GLASS.guest];
      const lids = [SEA_GLASS.fabric[1], SEA_GLASS.wood[2], SEA_GLASS.metal[2]];
      for (let i = 0; i < 3; i++) {
        const dx = (i - 1) * 0.32;
        this.box(this.root, x + dx, 1.12, z, 0.12, 0.16, 0.11, bodies[i] ?? SEA_GLASS.cream);
        this.box(this.root, x + dx, 1.21, z, 0.08, 0.04, 0.08, lids[i] ?? SEA_GLASS.wood[2]);
      }
      return;
    }
    for (const dx of [-0.32, -0.06, 0.2]) {
      this.box(this.root, x + dx, 1.12, z, 0.045, 0.16, 0.12, SEA_GLASS.cream);
      this.box(this.root, x + dx, 1.12, z + 0.01, 0.028, 0.12, 0.08, SEA_GLASS.metal[0]);
      this.box(this.root, x + dx, 1.12, z, 0.05, 0.03, 0.13, SEA_GLASS.metal[2]);
    }
  }

  private foliage(parent: Group, x: number, y: number, z: number): void {
    const material = this.leafMaterial();
    for (const rotation of [0, Math.PI / 2]) {
      const mesh = new Mesh(this.decal, material);
      mesh.position.set(x, y, z);
      mesh.rotation.y = rotation;
      mesh.scale.set(0.74, 0.58, 1);
      parent.add(mesh);
    }
  }

  private chairMesh(parent: Group, cx: number, cz: number, rotationY: number): void {
    const chair = new Group();
    chair.position.set(cx, 0, cz);
    chair.rotation.y = rotationY;
    parent.add(chair);

    this.shadow(chair, 0, 0, 0.66, 0.66);
    for (const lx of [-0.18, 0.18]) {
      for (const lz of [-0.16, 0.16]) {
        this.box(chair, lx, 0.08, lz, 0.055, 0.16, 0.055, SEA_GLASS.wood[2]);
      }
    }
    this.box(chair, 0, 0.18, 0.01, 0.48, 0.06, 0.46, SEA_GLASS.wood[1], true);
    this.box(chair, 0, 0.235, 0.02, 0.38, 0.055, 0.36, SEA_GLASS.fabric[1]);
    this.box(chair, 0, 0.268, 0.02, 0.32, 0.02, 0.28, SEA_GLASS.fabric[0]);
    this.box(chair, -0.2, 0.38, -0.18, 0.055, 0.4, 0.055, SEA_GLASS.wood[2]);
    this.box(chair, 0.2, 0.38, -0.18, 0.055, 0.4, 0.055, SEA_GLASS.wood[2]);
    this.box(chair, 0, 0.56, -0.18, 0.46, 0.05, 0.06, SEA_GLASS.wood[1], true);
    this.box(chair, 0, 0.4, -0.18, 0.34, 0.26, 0.04, SEA_GLASS.fabric[0]);
    this.box(chair, 0, 0.4, -0.155, 0.28, 0.2, 0.02, SEA_GLASS.fabric[1]);
  }

  private placeSetting(parent: Group, x: number, z: number, wide: boolean): void {
    this.box(parent, x, 0.5, z, wide ? 0.34 : 0.24, 0.012, wide ? 0.36 : 0.22, SEA_GLASS.fabric[1]);
    this.box(parent, x, 0.51, z, wide ? 0.2 : 0.15, 0.012, wide ? 0.18 : 0.14, SEA_GLASS.cream);
    this.box(parent, x, 0.518, z, wide ? 0.09 : 0.07, 0.008, wide ? 0.08 : 0.06, SEA_GLASS.metal[0]);
  }

  private centerpiece(parent: Group, x: number, z: number): void {
    this.box(parent, x, 0.545, z, 0.08, 0.09, 0.08, SEA_GLASS.cream);
    this.box(parent, x, 0.595, z, 0.065, 0.03, 0.065, SEA_GLASS.fabric[0]);
    this.box(parent, x, 0.63, z, 0.09, 0.045, 0.08, SEA_GLASS.leaf[0]);
  }

  private entranceFrame(origin: Tile, gridWidth: number, gridHeight: number): void {
    const frame = new Group();
    const cx = origin.x + 0.5;
    const cz = origin.y + 0.5;
    frame.position.set(cx, 0, cz);

    let offsetX = 0;
    let offsetZ = 0.46;
    let rotY = 0;
    if (origin.y >= gridHeight - 1) {
      offsetZ = 0.46;
      rotY = 0;
    } else if (origin.y <= 0) {
      offsetZ = -0.46;
      rotY = Math.PI;
    } else if (origin.x <= 0) {
      offsetX = -0.46;
      offsetZ = 0;
      rotY = -Math.PI / 2;
    } else if (origin.x >= gridWidth - 1) {
      offsetX = 0.46;
      offsetZ = 0;
      rotY = Math.PI / 2;
    }

    const arch = new Group();
    arch.position.set(offsetX, 0, offsetZ);
    arch.rotation.y = rotY;
    frame.add(arch);

    this.box(arch, -0.48, 0.64, 0, 0.11, 1.28, 0.13, SEA_GLASS.wood[2], true);
    this.box(arch, 0.48, 0.64, 0, 0.11, 1.28, 0.13, SEA_GLASS.wood[2], true);
    this.box(arch, -0.48, 0.64, 0.055, 0.045, 0.92, 0.02, SEA_GLASS.wood[1]);
    this.box(arch, 0.48, 0.64, 0.055, 0.045, 0.92, 0.02, SEA_GLASS.wood[1]);
    this.box(arch, 0.36, 0.72, 0.09, 0.035, 0.12, 0.03, SEA_GLASS.metal[0]);
    this.box(arch, 0, 1.32, 0, 1.14, 0.14, 0.16, SEA_GLASS.frame, true);
    this.box(arch, 0, 1.24, 0.1, 1.06, 0.1, 0.14, SEA_GLASS.fabric[0]);
    this.box(arch, 0, 1.24, 0.175, 0.94, 0.04, 0.02, SEA_GLASS.cream);
    this.box(arch, 0, 0.02, 0, 1.06, 0.04, 0.12, SEA_GLASS.wood[1]);
    this.box(arch, 0, 0.045, 0.07, 0.9, 0.015, 0.03, SEA_GLASS.line);

    this.root.add(frame);
  }

  private furniture(object: PlacedObject, gridWidth: number, gridHeight: number): void {
    const { kind, origin, rotation } = object;
    const { w, h } = footprintSize(kind, rotation);
    const def = CATALOG[kind];
    const group = new Group();
    group.position.set(origin.x + w / 2, 0, origin.y + h / 2);
    group.rotation.y = -rotation * Math.PI / 2;
    this.root.add(group);
    const box = (x: number, y: number, z: number, width: number, height: number, depth: number, color = def.color, ink = false) =>
      this.box(group, x, y, z, width, height, depth, color, ink);

    if (isTableKind(kind)) {
      const span = def.footprint.w;
      const wide = span >= 1.5;
      this.shadow(group, 0, 0, span + 0.12, 0.9);
      const depth = 0.68;
      const topY = 0.44;
      const topH = 0.1;
      box(0, topY, 0, span - 0.06, topH, depth, SEA_GLASS.wood[0], true);
      const lipY = topY + topH / 2 - 0.012;
      box(0, lipY, depth / 2 - 0.015, span - 0.1, 0.02, 0.03, SEA_GLASS.highlight);
      box(0, lipY, -depth / 2 + 0.015, span - 0.1, 0.02, 0.03, SEA_GLASS.highlight);
      box(span / 2 - 0.055, lipY, 0, 0.028, 0.02, depth - 0.08, SEA_GLASS.highlight);
      box(-span / 2 + 0.055, lipY, 0, 0.028, 0.02, depth - 0.08, SEA_GLASS.highlight);
      for (const x of wide ? [-0.42, 0.42] : [-0.2, 0.2]) this.placeSetting(group, x, 0.02, wide);
      this.centerpiece(group, 0, wide ? 0.02 : -0.18);
      for (const lx of [-span / 2 + 0.16, span / 2 - 0.16]) {
        for (const lz of [-0.22, 0.22]) box(lx, 0.195, lz, 0.07, 0.39, 0.07, SEA_GLASS.wood[2]);
      }
      for (const { dx, dy } of def.interactionTiles) {
        const sx = dx - (span - 1) / 2;
        const sz = dy;
        let rotY = 0;
        if (dy < 0) rotY = 0;
        else if (dy > 0) rotY = Math.PI;
        else if (dx < 0) rotY = Math.PI / 2;
        else if (dx > 0) rotY = -Math.PI / 2;
        this.chairMesh(group, sx, sz, rotY);
      }
      return;
    }

    switch (kind) {
      case 'entrance':
        box(0, 0.016, 0, 0.87, 0.032, 0.69);
        for (const z of [-0.19, 0, 0.19]) box(0, 0.034, z, 0.68, 0.008, 0.036, SEA_GLASS.kitchen[1]);
        this.entranceFrame(origin, gridWidth, gridHeight);
        break;
      case 'chair':
        this.chairMesh(group, 0, 0, 0);
        break;
      case 'decor':
        this.shadow(group, 0, 0, 0.7, 0.7);
        box(0, 0.12, 0, 0.36, 0.24, 0.34, SEA_GLASS.wood[1], true);
        box(0, 0.26, 0, 0.44, 0.07, 0.42, SEA_GLASS.guest);
        box(0, 0.3, 0, 0.32, 0.03, 0.3, SEA_GLASS.frame);
        this.foliage(group, 0, 0.58, 0);
        break;
      case 'fridge':
        this.shadow(group, 0, 0, 1.04, 1.02);
        box(0, 0.58, 0, 0.82, 1.16, 0.78, SEA_GLASS.metal[0], true);
        box(0, 0.06, 0, 0.84, 0.08, 0.8, SEA_GLASS.metal[2]);
        box(0, 0.4, 0.4, 0.68, 0.58, 0.03, SEA_GLASS.metal[1]);
        box(0, 0.4, 0.42, 0.6, 0.5, 0.02, SEA_GLASS.wall[0]);
        box(0, 0.72, 0.4, 0.7, 0.025, 0.03, SEA_GLASS.line);
        box(0, 0.96, 0.4, 0.68, 0.32, 0.03, SEA_GLASS.metal[1]);
        box(0, 0.96, 0.42, 0.6, 0.24, 0.02, SEA_GLASS.metal[0]);
        box(0.28, 0.58, 0.445, 0.04, 0.28, 0.03, SEA_GLASS.frame);
        break;
      case 'cooker':
        this.shadow(group, 0, 0, 1.04, 1.0);
        box(0, 0.31, 0, 0.84, 0.62, 0.76, SEA_GLASS.metal[1], true);
        box(-0.4, 0.31, 0, 0.05, 0.56, 0.72, SEA_GLASS.metal[2]);
        box(0.4, 0.31, 0, 0.05, 0.56, 0.72, SEA_GLASS.metal[2]);
        box(0, 0.3, 0.395, 0.56, 0.36, 0.03, SEA_GLASS.metal[0]);
        box(0, 0.33, 0.415, 0.3, 0.2, 0.02, SEA_GLASS.line);
        this.flatBox(group, 0, 0.33, 0.43, 0.2, 0.12, 0.015, SEA_GLASS.metal[2]);
        box(-0.04, 0.36, 0.442, 0.05, 0.02, 0.01, SEA_GLASS.metal[0]);
        box(0, 0.16, 0.43, 0.32, 0.035, 0.03, SEA_GLASS.line);
        for (const x of [-0.27, -0.09, 0.09, 0.27]) box(x, 0.56, 0.4, 0.07, 0.05, 0.045, SEA_GLASS.line);
        box(0, 0.635, 0, 0.74, 0.03, 0.64, SEA_GLASS.line);
        box(-0.16, 0.67, -0.06, 0.18, 0.015, 0.16, SEA_GLASS.metal[2]);
        box(0.16, 0.67, 0.1, 0.16, 0.015, 0.14, SEA_GLASS.metal[2]);
        box(0.22, 0.67, -0.16, 0.22, 0.015, 0.06, SEA_GLASS.metal[0]);
        box(-0.16, 0.74, -0.06, 0.14, 0.12, 0.13, SEA_GLASS.cream);
        box(-0.16, 0.69, -0.06, 0.15, 0.03, 0.14, SEA_GLASS.metal[2]);
        box(-0.16, 0.81, -0.06, 0.12, 0.025, 0.11, SEA_GLASS.metal[0]);
        box(-0.16, 0.835, -0.06, 0.04, 0.03, 0.04, SEA_GLASS.line);
        break;
      case 'prep':
        this.shadow(group, 0, 0, 1.02, 0.96);
        box(0, 0.28, 0, 0.86, 0.56, 0.74, SEA_GLASS.wood[0], true);
        for (const x of [-0.2, 0.2]) {
          box(x, 0.3, 0.385, 0.32, 0.36, 0.02, SEA_GLASS.wood[2]);
          box(x, 0.3, 0.4, 0.26, 0.28, 0.015, SEA_GLASS.wood[1]);
          box(x, 0.3, 0.415, 0.08, 0.035, 0.018, SEA_GLASS.highlight);
        }
        box(0, 0.59, 0, 0.94, 0.07, 0.82, SEA_GLASS.metal[0], true);
        box(-0.1, 0.64, 0.02, 0.36, 0.025, 0.28, SEA_GLASS.line);
        box(-0.1, 0.655, -0.08, 0.08, 0.012, 0.06, SEA_GLASS.highlight);
        box(0.16, 0.655, 0.02, 0.16, 0.03, 0.14, SEA_GLASS.cream);
        box(0.16, 0.68, 0.02, 0.11, 0.025, 0.1, SEA_GLASS.leaf[0]);
        box(0.18, 0.695, 0.04, 0.04, 0.015, 0.035, SEA_GLASS.highlight);
        box(0.26, 0.66, -0.08, 0.05, 0.025, 0.05, SEA_GLASS.guest);
        break;
      case 'pass': {
        const span = def.footprint.w;
        this.shadow(group, 0, 0, span + 0.08, 0.98);
        box(0, 0.28, 0, span - 0.14, 0.56, 0.72, SEA_GLASS.metal[1], true);
        for (const z of [-1, 1]) {
          for (const x of [-span * 0.22, span * 0.22]) {
            box(x, 0.3, z * 0.375, span * 0.28, 0.32, 0.025, SEA_GLASS.metal[2]);
            box(x, 0.3, z * 0.395, span * 0.22, 0.24, 0.018, SEA_GLASS.metal[0]);
            box(x, 0.3, z * 0.41, 0.1, 0.035, 0.016, SEA_GLASS.highlight);
          }
        }
        box(0, 0.59, 0, span - 0.04, 0.08, 0.84, SEA_GLASS.metal[0], true);
        box(0, 0.68, -0.34, span - 0.12, 0.1, 0.06, SEA_GLASS.frame);
        break;
      }
      case 'dishwasher':
        this.shadow(group, 0, 0, 1.04, 1.0);
        box(0, 0.36, 0, 0.84, 0.72, 0.78, SEA_GLASS.metal[1], true);
        box(0, 0.05, 0, 0.86, 0.06, 0.8, SEA_GLASS.metal[2]);
        box(0, 0.36, 0.405, 0.66, 0.5, 0.03, SEA_GLASS.metal[0]);
        box(0, 0.36, 0.425, 0.56, 0.4, 0.016, SEA_GLASS.wall[0]);
        box(0, 0.58, 0.405, 0.68, 0.02, 0.03, SEA_GLASS.line);
        box(0, 0.46, 0.445, 0.36, 0.04, 0.025, SEA_GLASS.frame);
        break;
      case 'bin':
        this.shadow(group, 0, 0, 0.78, 0.78);
        box(0, 0.24, 0, 0.52, 0.48, 0.52, SEA_GLASS.wall[2], true);
        box(0, 0.24, 0.27, 0.4, 0.32, 0.02, SEA_GLASS.metal[1]);
        box(0, 0.24, 0.285, 0.015, 0.24, 0.015, SEA_GLASS.line);
        box(0, 0.34, 0.295, 0.12, 0.03, 0.02, SEA_GLASS.highlight);
        box(0, 0.5, 0, 0.58, 0.06, 0.58, SEA_GLASS.frame, true);
        box(0, 0.535, 0, 0.4, 0.02, 0.4, SEA_GLASS.metal[0]);
        break;
      default: {
        const span = def.footprint.w;
        this.shadow(group, 0, 0, span + 0.06, 0.96);
        box(0, 0.27, 0, span - 0.18, 0.54, 0.7, def.color, true);
        box(0, 0.3, 0.36, span * 0.55, 0.28, 0.025, SEA_GLASS.line);
        box(0, 0.3, 0.38, 0.12, 0.04, 0.02, SEA_GLASS.highlight);
        box(0, 0.59, 0, span - 0.08, 0.1, 0.8, SEA_GLASS.metal[0]);
      }
    }
  }
}
