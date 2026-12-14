import {
  BoxGeometry, CanvasTexture, Color, Group, InstancedMesh, Mesh,
  MeshBasicMaterial, MeshLambertMaterial, Object3D, PlaneGeometry, SRGBColorSpace,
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
  private readonly shadowPlane = new PlaneGeometry(1, 1);
  private readonly shadowTex = createContactShadowTexture();
  private readonly shadowMat = new MeshBasicMaterial({
    map: this.shadowTex,
    transparent: true,
    depthWrite: false,
  });
  private readonly materials = new Map<string, MeshLambertMaterial>();
  private tiles: InstancedMesh | undefined;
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
    this.box(this.root, width / 2, -0.22, height / 2, width + 0.24, 0.38, height + 0.24, SEA_GLASS.frame);
    this.box(this.root, width / 2, -0.09, height / 2, width, 0.14, height, SEA_GLASS.seam);

    const tiles = new InstancedMesh(this.cube, this.material('#ffffff'), width * height);
    const tile = new Object3D();
    const color = new Color();
    tile.scale.set(0.974, 0.08, 0.974);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = y * width + x;
        const palette = zones[index] === 2 ? SEA_GLASS.kitchen : SEA_GLASS.floor;
        tile.position.set(x + 0.5, -0.04, y + 0.5);
        tile.updateMatrix();
        tiles.setMatrixAt(index, tile.matrix);
        tiles.setColorAt(index, color.set(palette[(x + y) % palette.length]!));
      }
    }
    this.tiles = tiles;
    this.root.add(tiles);

    this.perimeterWalls(width, height, zones, objects);

    for (const wall of walls) {
      const [x = 0, y = 0] = wall.split(',').map(Number);
      this.shadow(this.root, x + 0.5, y + 0.5, 1.04, 0.52);
      this.box(this.root, x + 0.5, 0.29, y + 0.5, 1, 0.58, 0.29, SEA_GLASS.wall[0]);
      this.box(this.root, x + 0.5, 0.61, y + 0.5, 1, 0.06, 0.32, SEA_GLASS.wall[2]);
    }
    for (const object of objects) this.furniture(object, width, height);

    return true;
  }

  dispose(): void {
    this.clear();
    this.cube.dispose();
    this.shadowPlane.dispose();
    this.shadowMat.dispose();
    this.shadowTex.dispose();
    for (const material of this.materials.values()) material.dispose();
    this.materials.clear();
  }

  private clear(): void {
    this.tiles?.dispose();
    this.tiles = undefined;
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

  private box(parent: Group, x: number, y: number, z: number, w: number, h: number, d: number, color: string): void {
    const box = new Mesh(this.cube, this.material(color));
    box.position.set(x, y, z);
    box.scale.set(w, h, d);
    parent.add(box);
  }

  private shadow(parent: Group, x: number, z: number, w: number, d: number): void {
    const mesh = new Mesh(this.shadowPlane, this.shadowMat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(x, 0.004, z);
    mesh.scale.set(w, d, 1);
    parent.add(mesh);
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

    // Corner post joining back and left cutaway walls.
    this.box(this.root, -WALL_THICK / 2, WALL_HEIGHT / 2, -WALL_THICK / 2, WALL_THICK, WALL_HEIGHT, WALL_THICK, SEA_GLASS.wall[1]);
    this.box(this.root, -WALL_THICK / 2, WALL_HEIGHT + 0.03, -WALL_THICK / 2, WALL_THICK + 0.04, 0.06, WALL_THICK + 0.04, SEA_GLASS.frame);

    // Back wall along z = 0 (kitchen side in starter).
    for (let x = 0; x < width; x++) {
      if (openNorth.has(x)) continue;
      const isKitchen = zones[x] === 2;
      const cx = x + 0.5;
      const cz = -WALL_THICK / 2;
      this.box(this.root, cx, 0.06, cz, 1, 0.12, WALL_THICK, SEA_GLASS.wall[2]);
      this.box(this.root, cx, 0.36, cz, 1, 0.48, WALL_THICK, isKitchen ? SEA_GLASS.kitchen[1] : SEA_GLASS.wall[1]);
      this.box(this.root, cx, 1.02, cz, 1, 0.84, WALL_THICK, SEA_GLASS.wall[0]);
      this.box(this.root, cx, WALL_HEIGHT + 0.03, cz, 1.01, 0.06, WALL_THICK + 0.04, SEA_GLASS.frame);
    }

    // Left wall along x = 0 (transitions from kitchen to dining room).
    for (let z = 0; z < height; z++) {
      if (openWest.has(z)) continue;
      const isKitchen = zones[z * width] === 2;
      const cx = -WALL_THICK / 2;
      const cz = z + 0.5;
      this.box(this.root, cx, 0.06, cz, WALL_THICK, 0.12, 1, SEA_GLASS.wall[2]);
      this.box(this.root, cx, 0.36, cz, WALL_THICK, 0.48, 1, isKitchen ? SEA_GLASS.kitchen[1] : SEA_GLASS.wall[1]);
      this.box(this.root, cx, 1.02, cz, WALL_THICK, 0.84, 1, SEA_GLASS.wall[0]);
      this.box(this.root, cx, WALL_HEIGHT + 0.03, cz, WALL_THICK + 0.04, 0.06, 1.01, SEA_GLASS.frame);
    }

    // Sunlit sea-glass café window on the dining section of the left wall.
    if (height >= 8) {
      const winZ = Math.min(height - 2.5, Math.max(5.5, height * 0.68));
      const wx = 0.015;
      this.box(this.root, wx, 0.96, winZ, 0.05, 0.62, 2.1, SEA_GLASS.frame);
      this.box(this.root, wx + 0.01, 0.96, winZ, 0.04, 0.5, 1.94, SEA_GLASS.sky);
      this.box(this.root, wx + 0.02, 1.08, winZ - 0.36, 0.03, 0.18, 0.65, SEA_GLASS.sun);
      this.box(this.root, wx + 0.02, 0.96, winZ, 0.045, 0.54, 0.06, SEA_GLASS.frame);
      this.box(this.root, wx + 0.02, 0.64, winZ, 0.09, 0.06, 2.2, SEA_GLASS.cream);
    }

    // Subtle kitchen pass-through transom window on the back wall.
    if (width >= 9) {
      const winX = width * 0.56;
      const wz = 0.015;
      this.box(this.root, winX, 1.08, wz, 2.0, 0.42, 0.05, SEA_GLASS.frame);
      this.box(this.root, winX, 1.08, wz + 0.01, 1.84, 0.3, 0.04, SEA_GLASS.view);
      this.box(this.root, winX, 1.08, wz + 0.02, 0.06, 0.34, 0.045, SEA_GLASS.frame);
    }
  }

  private chairMesh(parent: Group, cx: number, cz: number, rotationY: number): void {
    const chair = new Group();
    chair.position.set(cx, 0, cz);
    chair.rotation.y = rotationY;
    parent.add(chair);

    this.shadow(chair, 0, 0, 0.66, 0.66);
    // Slim wood legs
    for (const lx of [-0.17, 0.17]) {
      for (const lz of [-0.16, 0.16]) {
        this.box(chair, lx, 0.09, lz, 0.07, 0.18, 0.07, SEA_GLASS.wood[2]);
      }
    }
    // Coral seat cushion
    this.box(chair, 0, 0.21, 0, 0.46, 0.1, 0.44, SEA_GLASS.fabric[0]);
    // Backrest on the -z side (chair faces +z)
    this.box(chair, 0, 0.41, -0.18, 0.46, 0.34, 0.09, SEA_GLASS.fabric[1]);
    this.box(chair, 0, 0.59, -0.18, 0.48, 0.04, 0.1, SEA_GLASS.wood[1]);
  }

  private entranceFrame(origin: Tile, gridWidth: number, gridHeight: number): void {
    const frame = new Group();
    const cx = origin.x + 0.5;
    const cz = origin.y + 0.5;
    frame.position.set(cx, 0, cz);

    // Orient the doorway flush with whichever perimeter edge the entrance touches.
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

    // Left and right wooden doorjamb posts
    this.box(arch, -0.48, 0.64, 0, 0.11, 1.28, 0.13, SEA_GLASS.wood[2]);
    this.box(arch, 0.48, 0.64, 0, 0.11, 1.28, 0.13, SEA_GLASS.wood[2]);
    // Header lintel + Sea Glass trim & small awning strip
    this.box(arch, 0, 1.32, 0, 1.14, 0.14, 0.16, SEA_GLASS.frame);
    this.box(arch, 0, 1.24, 0.1, 1.06, 0.1, 0.14, SEA_GLASS.fabric[0]);
    this.box(arch, 0, 1.24, 0.175, 0.94, 0.04, 0.02, SEA_GLASS.cream);
    // Threshold sill bar
    this.box(arch, 0, 0.02, 0, 1.06, 0.04, 0.12, SEA_GLASS.wood[1]);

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
    const box = (x: number, y: number, z: number, width: number, height: number, depth: number, color = def.color) =>
      this.box(group, x, y, z, width, height, depth, color);

    if (isTableKind(kind)) {
      const tableWidth = def.footprint.w;
      this.shadow(group, 0, 0, tableWidth + 0.12, 0.9);
      box(0, 0.43, 0, tableWidth - 0.12, 0.14, 0.59);
      box(0, 0.503, 0, tableWidth - 0.28, 0.012, 0.36, SEA_GLASS.cream);
      for (const { dx, dy } of def.interactionTiles) {
        const sx = dx - (tableWidth - 1) / 2;
        const sz = dy;
        // Face chair toward the table center: chairMesh faces +z at rotY = 0.
        let rotY = 0;
        if (dy < 0) rotY = 0;
        else if (dy > 0) rotY = Math.PI;
        else if (dx < 0) rotY = Math.PI / 2;
        else if (dx > 0) rotY = -Math.PI / 2;
        this.chairMesh(group, sx, sz, rotY);
      }
      for (const x of [-tableWidth / 2 + 0.18, tableWidth / 2 - 0.18]) {
        for (const z of [-0.19, 0.19]) box(x, 0.18, z, 0.11, 0.36, 0.11, SEA_GLASS.wood[2]);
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
        this.shadow(group, 0, 0, 0.82, 0.82);
        box(0, 0.17, 0, 0.46, 0.34, 0.46, SEA_GLASS.wood[1]);
        box(0, 0.44, 0, 0.57, 0.28, 0.55);
        box(-0.08, 0.65, 0.06, 0.34, 0.21, 0.29, SEA_GLASS.leaf[1]);
        break;
      case 'fridge':
        this.shadow(group, 0, 0, 1.04, 1.02);
        box(0, 0.55, 0, 0.81, 1.1, 0.79);
        box(0, 0.39, 0.403, 0.72, 0.62, 0.035, SEA_GLASS.metal[0]);
        box(0, 0.91, 0.403, 0.72, 0.3, 0.035, SEA_GLASS.wall[0]);
        box(0.23, 0.53, 0.436, 0.05, 0.22, 0.035, SEA_GLASS.frame);
        break;
      case 'cooker':
        this.shadow(group, 0, 0, 1.04, 1.0);
        box(0, 0.32, 0, 0.83, 0.64, 0.78);
        box(0, 0.66, 0, 0.86, 0.08, 0.8, SEA_GLASS.metal[1]);
        for (const x of [-0.22, 0.22]) {
          for (const z of [-0.19, 0.19]) box(x, 0.72, z, 0.21, 0.04, 0.2, SEA_GLASS.line);
        }
        break;
      case 'dishwasher':
        this.shadow(group, 0, 0, 1.04, 1.0);
        box(0, 0.36, 0, 0.84, 0.72, 0.79);
        box(0, 0.35, 0.405, 0.68, 0.54, 0.04, SEA_GLASS.metal[0]);
        box(0, 0.51, 0.438, 0.48, 0.05, 0.03, SEA_GLASS.frame);
        break;
      case 'bin':
        this.shadow(group, 0, 0, 0.78, 0.78);
        box(0, 0.23, 0, 0.52, 0.46, 0.52);
        box(0, 0.49, 0, 0.58, 0.08, 0.58, SEA_GLASS.frame);
        break;
      default: {
        const width = def.footprint.w;
        this.shadow(group, 0, 0, width + 0.06, 0.96);
        box(0, 0.27, 0, width - 0.21, 0.54, 0.69);
        box(0, 0.59, 0, width - 0.12, 0.1, 0.8, kind === 'prep' ? SEA_GLASS.wood[0] : SEA_GLASS.metal[0]);
      }
    }
  }
}
