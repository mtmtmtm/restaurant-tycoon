import { BoxGeometry, Color, Group, InstancedMesh, Mesh, MeshLambertMaterial, Object3D, Vector3 } from 'three';
import { CATALOG } from '../config/catalog';
import type { RestaurantState } from '../empire/types';
import { isWalkable, tileKey, type GridState } from '../sim/grid';
import { footprintSize, footprintTilesOf, isTableKind, type PlacedObject } from '../sim/layout';
import type { Tile } from '../sim/types';
import { SEA_GLASS } from './palette';

const NEIGHBORS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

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
  readonly tables = new Map<string, { root: Group; seats: readonly Vector3[] }>();
  readonly queueTiles: Tile[] = [];
  private readonly cube = new BoxGeometry(1, 1, 1);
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
    this.box(this.root, width / 2, -0.22, height / 2, width + 0.14, 0.38, height + 0.14, SEA_GLASS.frame);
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

    for (const wall of walls) {
      const [x = 0, y = 0] = wall.split(',').map(Number);
      this.box(this.root, x + 0.5, 0.29, y + 0.5, 1, 0.58, 0.29, SEA_GLASS.wall[0]);
      this.box(this.root, x + 0.5, 0.61, y + 0.5, 1, 0.06, 0.32, SEA_GLASS.wall[2]);
    }
    for (const object of objects) this.furniture(object);

    const entrance = objects.find(({ kind }) => kind === 'entrance')?.origin;
    if (entrance) {
      this.queueTiles.push(entrance);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          if (zones[y * width + x] === 1 && !grid.furnitureByTile[tileKey({ x, y })] && isWalkable(grid, { x, y })) {
            this.queueTiles.push({ x, y });
          }
        }
      }
      const distance = ({ x, y }: Tile) => Math.abs(x - entrance.x) + 2 * Math.abs(y - entrance.y);
      this.queueTiles.sort((a, b) => distance(a) - distance(b));
    }
    return true;
  }

  /** Render positions for seats, derived from the same rotated table as the boxes. */
  seatPosition(table: Group, seat: Vector3): Vector3 {
    return table.localToWorld(seat.clone());
  }

  dispose(): void {
    this.clear();
    this.cube.dispose();
    for (const material of this.materials.values()) material.dispose();
    this.materials.clear();
  }

  private clear(): void {
    this.tiles?.dispose();
    this.tiles = undefined;
    this.root.clear();
    this.tables.clear();
    this.queueTiles.length = 0;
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

  private furniture(object: PlacedObject): void {
    const { kind, origin, rotation, serviceId } = object;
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
      const seats: Vector3[] = [];
      box(0, 0.43, 0, tableWidth - 0.12, 0.14, 0.59);
      for (let seat = 0; seat < def.seatCount; seat++) {
        const x = tableWidth === 1 ? 0 : (seat < 2 ? -0.49 : 0.49);
        const z = seat % 2 === 0 ? 0.42 : -0.42;
        box(x, 0.16, z, 0.38, 0.14, 0.25, SEA_GLASS.fabric[0]);
        seats.push(new Vector3(x, 0.23, z));
      }
      for (const x of [-tableWidth / 2 + 0.18, tableWidth / 2 - 0.18]) {
        for (const z of [-0.19, 0.19]) box(x, 0.18, z, 0.11, 0.36, 0.11, SEA_GLASS.wood[2]);
      }
      if (serviceId) this.tables.set(serviceId, { root: group, seats });
      return;
    }

    switch (kind) {
      case 'entrance':
        box(0, 0.016, 0, 0.87, 0.032, 0.69);
        for (const z of [-0.19, 0, 0.19]) box(0, 0.034, z, 0.68, 0.008, 0.036, SEA_GLASS.kitchen[1]);
        break;
      case 'chair':
        box(0, 0.19, 0, 0.54, 0.22, 0.5);
        box(0, 0.36, -0.21, 0.54, 0.36, 0.12, SEA_GLASS.fabric[1]);
        break;
      case 'decor':
        box(0, 0.17, 0, 0.46, 0.34, 0.46, SEA_GLASS.wood[1]);
        box(0, 0.44, 0, 0.57, 0.28, 0.55);
        box(-0.08, 0.65, 0.06, 0.34, 0.21, 0.29, SEA_GLASS.leaf[1]);
        break;
      case 'fridge':
        box(0, 0.55, 0, 0.81, 1.1, 0.79);
        box(0, 0.39, 0.403, 0.72, 0.62, 0.035, SEA_GLASS.metal[0]);
        box(0, 0.91, 0.403, 0.72, 0.3, 0.035, SEA_GLASS.wall[0]);
        box(0.23, 0.53, 0.436, 0.05, 0.22, 0.035, SEA_GLASS.frame);
        break;
      case 'cooker':
        box(0, 0.32, 0, 0.83, 0.64, 0.78);
        box(0, 0.66, 0, 0.86, 0.08, 0.8, SEA_GLASS.metal[1]);
        for (const x of [-0.22, 0.22]) {
          for (const z of [-0.19, 0.19]) box(x, 0.72, z, 0.21, 0.04, 0.2, SEA_GLASS.line);
        }
        break;
      case 'dishwasher':
        box(0, 0.36, 0, 0.84, 0.72, 0.79);
        box(0, 0.35, 0.405, 0.68, 0.54, 0.04, SEA_GLASS.metal[0]);
        box(0, 0.51, 0.438, 0.48, 0.05, 0.03, SEA_GLASS.frame);
        break;
      case 'bin':
        box(0, 0.23, 0, 0.52, 0.46, 0.52);
        box(0, 0.49, 0, 0.58, 0.08, 0.58, SEA_GLASS.frame);
        break;
      default: {
        const width = def.footprint.w;
        box(0, 0.27, 0, width - 0.21, 0.54, 0.69);
        box(0, 0.59, 0, width - 0.12, 0.1, 0.8, kind === 'prep' ? SEA_GLASS.wood[0] : SEA_GLASS.metal[0]);
      }
    }
  }
}
