import {
  BoxGeometry, CanvasTexture, CylinderGeometry, Group, Mesh, MeshBasicMaterial,
  MeshLambertMaterial, NearestFilter, PlaneGeometry, Sprite, SpriteMaterial,
  SRGBColorSpace, type OrthographicCamera,
} from 'three';
import type { ObjectKind } from '../config/catalog';
import type { RestaurantState } from '../empire/types';
import { footprintSize, footprintTilesOf } from '../sim/layout';
import type { SimSnapshot } from '../sim/snapshot';
import type { Tile } from '../sim/types';
import {
  derivePassDishes,
  deriveStationBadges,
  deriveTableVisuals,
  deriveWorkIndicators,
  evaluatePlacementGhost,
  PopupTracker,
  type FloorToolOverlay,
  type PopupTone,
  type WorkIndicator,
} from './floorState';
import { SEA_GLASS } from './palette';

interface ProgressRingSlot {
  sprite: Sprite;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: CanvasTexture;
  material: SpriteMaterial;
  lastKey: string;
}

interface PlateVisualGroup {
  root: Group;
  food: Mesh;
  garnish: Mesh;
  smudge: Mesh;
  plate: Mesh;
}

function makeTexture(canvas: HTMLCanvasElement, pixel = true): CanvasTexture {
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  if (pixel) {
    texture.generateMipmaps = false;
    texture.minFilter = texture.magFilter = NearestFilter;
  }
  return texture;
}

function createBadgeTexture(kind: 'worn' | 'broken' | 'dirty'): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 40;
  canvas.height = 40;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not draw badge texture');

  const bg = kind === 'broken' ? '#d44743' : kind === 'worn' ? '#e08e36' : '#c6835c';
  const rim = SEA_GLASS.line;

  // Rounded pill / circle badge with bold outline
  ctx.beginPath();
  ctx.arc(20, 20, 16, 0, Math.PI * 2);
  ctx.fillStyle = rim;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(20, 20, 13.5, 0, Math.PI * 2);
  ctx.fillStyle = bg;
  ctx.fill();

  ctx.fillStyle = SEA_GLASS.cream;
  ctx.strokeStyle = SEA_GLASS.cream;
  if (kind === 'broken') {
    // Bold exclamation + crack mark
    ctx.fillRect(17.5, 10, 5, 12);
    ctx.fillRect(17.5, 25, 5, 5);
  } else if (kind === 'worn') {
    // Crisp wrench silhouette
    ctx.lineWidth = 3.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(13, 27);
    ctx.lineTo(23, 17);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(24.5, 15.5, 5, 0.35 * Math.PI, 1.85 * Math.PI);
    ctx.lineWidth = 3;
    ctx.stroke();
  } else {
    // Dirty table icon: tilted plate + crumbs/stink lines
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.ellipse(20, 24, 9.5, 4, -0.15, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#5c3c31';
    ctx.fillRect(16, 22, 3, 2);
    ctx.fillRect(21, 23, 4, 2);
    ctx.strokeStyle = SEA_GLASS.cream;
    ctx.lineWidth = 2;
    for (const sx of [15, 20, 25]) {
      ctx.beginPath();
      ctx.moveTo(sx, 17);
      ctx.quadraticCurveTo(sx - 2, 13.5, sx + 1, 10);
      ctx.stroke();
    }
  }
  return makeTexture(canvas, false);
}

function drawProgressRing(ctx: CanvasRenderingContext2D, item: WorkIndicator): void {
  const size = 48;
  const cx = size / 2;
  const cy = size / 2;
  ctx.clearRect(0, 0, size, size);

  const accent = item.category === 'kitchen'
    ? '#e6833c'
    : item.category === 'cleaning'
      ? '#4aa39a'
      : '#e0a23a';

  // Dark sea-glass backing disc
  ctx.beginPath();
  ctx.arc(cx, cy, 20, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(61, 85, 85, 0.92)';
  ctx.fill();

  // Inner cream center
  ctx.beginPath();
  ctx.arc(cx, cy, 11.5, 0, Math.PI * 2);
  ctx.fillStyle = SEA_GLASS.cream;
  ctx.fill();

  // Background track arc
  ctx.beginPath();
  ctx.arc(cx, cy, 15.2, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(255, 247, 222, 0.35)';
  ctx.lineWidth = 4.6;
  ctx.stroke();

  // Active progress arc (clockwise from 12 o'clock)
  const start = -Math.PI / 2;
  const end = start + Math.PI * 2 * Math.max(0.03, Math.min(1, item.progress));
  ctx.beginPath();
  ctx.arc(cx, cy, 15.2, start, end);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 4.6;
  ctx.lineCap = 'round';
  ctx.stroke();

  // Crisp mini center icon matching job kind
  ctx.fillStyle = SEA_GLASS.line;
  if (item.kind === 'cook_order') {
    // Flame
    ctx.fillStyle = '#d95d39';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 6);
    ctx.quadraticCurveTo(cx + 6, cy, cx, cy + 6);
    ctx.quadraticCurveTo(cx - 6, cy, cx, cy - 6);
    ctx.fill();
  } else if (item.kind === 'prep_order') {
    // Chop block / blade
    ctx.fillRect(cx - 5, cy - 2, 10, 4);
    ctx.fillStyle = '#b98571';
    ctx.fillRect(cx + 2, cy - 5, 3, 4);
  } else if (item.kind === 'wash_dishes' || item.kind === 'clear_table') {
    // Bubbles / sparkle
    ctx.fillStyle = '#3f8f88';
    ctx.beginPath();
    ctx.arc(cx - 3, cy + 2, 3.2, 0, Math.PI * 2);
    ctx.arc(cx + 3, cy - 2.5, 2.5, 0, Math.PI * 2);
    ctx.arc(cx + 3.5, cy + 3.5, 1.8, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Service plate / speech dot
    ctx.fillStyle = '#2c6168';
    ctx.beginPath();
    ctx.arc(cx, cy, 4.2, 0, Math.PI * 2);
    ctx.fill();
  }
}

function createPopupTexture(text: string, tone: PopupTone): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 56;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not draw popup texture');

  const fill = tone === 'cash' ? '#2f8a5b' : tone === 'rep_up' ? '#d98f26' : '#c9433f';
  const stroke = SEA_GLASS.line;

  // Rounded pill
  const x = 10;
  const y = 8;
  const w = 140;
  const h = 40;
  const r = 18;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();

  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = stroke;
  ctx.stroke();

  ctx.font = 'bold 24px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = SEA_GLASS.cream;
  ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 1);

  return makeTexture(canvas, false);
}

function ghostHeightFor(kind: ObjectKind): number {
  switch (kind) {
    case 'entrance': return 0.08;
    case 'fridge': return 1.1;
    case 'cooker': return 0.72;
    case 'dishwasher': return 0.74;
    case 'bin': return 0.52;
    case 'decor': return 0.74;
    case 'chair': return 0.58;
    default: return 0.56;
  }
}

/**
 * Dynamic floor visuals rendered on top of the static room:
 * plates on pass & tables, dirty badges, station work progress rings,
 * worn/broken badges, hover/selection/place ghost, and pay/walkout popups.
 */
export class FloorVisuals {
  readonly root = new Group();
  private readonly popups = new PopupTracker();

  // Shared geometries & materials for 3D plates/dishes
  private readonly plateGeo = new CylinderGeometry(0.16, 0.125, 0.035, 12);
  private readonly foodGeo = new CylinderGeometry(0.095, 0.11, 0.055, 10);
  private readonly garnishGeo = new BoxGeometry(0.055, 0.03, 0.055);
  private readonly smudgeGeo = new CylinderGeometry(0.085, 0.09, 0.015, 8);
  private readonly cleanPlateMat = new MeshLambertMaterial({ color: SEA_GLASS.cream });
  private readonly dirtyPlateMat = new MeshLambertMaterial({ color: '#d7cdb9' });
  private readonly foodMat = new MeshLambertMaterial({ color: '#d98a4e' });
  private readonly garnishMat = new MeshLambertMaterial({ color: SEA_GLASS.leaf[0] });
  private readonly smudgeMat = new MeshLambertMaterial({ color: '#7d5c4c' });

  // Shared geometries & materials for tile highlights and placement ghost
  private readonly tilePlane = new PlaneGeometry(0.96, 0.96);
  private readonly dotPlane = new PlaneGeometry(0.28, 0.28);
  private readonly unitBox = new BoxGeometry(1, 1, 1);
  private readonly hoverMat = new MeshBasicMaterial({
    color: SEA_GLASS.cream, transparent: true, opacity: 0.32, depthWrite: false,
  });
  private readonly selectMat = new MeshBasicMaterial({
    color: '#3f968b', transparent: true, opacity: 0.38, depthWrite: false,
  });
  private readonly moveSourceMat = new MeshBasicMaterial({
    color: '#e0a23a', transparent: true, opacity: 0.38, depthWrite: false,
  });
  private readonly removeHoverMat = new MeshBasicMaterial({
    color: '#d9534f', transparent: true, opacity: 0.38, depthWrite: false,
  });
  private readonly ghostValidMat = new MeshBasicMaterial({
    color: '#4ea876', transparent: true, opacity: 0.42, depthWrite: false,
  });
  private readonly ghostInvalidMat = new MeshBasicMaterial({
    color: '#d9534f', transparent: true, opacity: 0.46, depthWrite: false,
  });
  private readonly ghostTileValidMat = new MeshBasicMaterial({
    color: '#4ea876', transparent: true, opacity: 0.34, depthWrite: false,
  });
  private readonly ghostTileInvalidMat = new MeshBasicMaterial({
    color: '#d9534f', transparent: true, opacity: 0.38, depthWrite: false,
  });
  private readonly interactionDotMat = new MeshBasicMaterial({
    color: SEA_GLASS.cream, transparent: true, opacity: 0.72, depthWrite: false,
  });

  // Badge textures & materials
  private readonly wornTex = createBadgeTexture('worn');
  private readonly brokenTex = createBadgeTexture('broken');
  private readonly dirtyTex = createBadgeTexture('dirty');
  private readonly wornMat = new SpriteMaterial({ map: this.wornTex, transparent: true, depthTest: false });
  private readonly brokenMat = new SpriteMaterial({ map: this.brokenTex, transparent: true, depthTest: false });
  private readonly dirtyMat = new SpriteMaterial({ map: this.dirtyTex, transparent: true, depthTest: false });

  // Cached popup textures by `${tone}:${text}`
  private readonly popupTextures = new Map<string, CanvasTexture>();

  // Pools
  private readonly platePool: PlateVisualGroup[] = [];
  private readonly badgePool: Sprite[] = [];
  private readonly ringPool: ProgressRingSlot[] = [];
  private readonly popupPool: Sprite[] = [];
  private readonly tileHighlightPool: Mesh[] = [];
  private readonly ghostBox: Mesh;
  private readonly interactionDotPool: Mesh[] = [];

  constructor() {
    this.ghostBox = new Mesh(this.unitBox, this.ghostValidMat);
    this.ghostBox.visible = false;
    this.ghostBox.renderOrder = 3;
    this.root.add(this.ghostBox);
  }

  sync(
    snapshot: SimSnapshot,
    site: Readonly<RestaurantState> | undefined,
    _camera: OrthographicCamera,
    alpha: number,
    overlay: FloorToolOverlay | null,
    hoveredTile: Tile | null,
  ): void {
    let plateCount = 0;
    let badgeCount = 0;
    let ringCount = 0;
    let popupCount = 0;
    let tileHighlightCount = 0;
    let dotCount = 0;

    // 1. Plates on pass
    const passDishes = derivePassDishes(snapshot, site);
    for (const dish of passDishes) {
      const slot = this.acquirePlate(plateCount++);
      slot.root.visible = true;
      slot.root.position.set(dish.x, dish.y, dish.z);
      slot.root.rotation.set(0, 0, 0);
      slot.plate.material = this.cleanPlateMat;
      slot.food.visible = true;
      slot.garnish.visible = true;
      slot.smudge.visible = false;
    }

    // 2. Active work progress rings (computed first so table/station badges avoid overlap)
    const rings = deriveWorkIndicators(snapshot, site, alpha);
    const clearingTableIds = new Set<string>();
    for (const w of Object.values(snapshot.service.work)) {
      if (w.started && w.kind === 'clear_table' && w.tableId) clearingTableIds.add(w.tableId);
    }
    for (const item of rings) {
      const slot = this.acquireRing(ringCount++);
      const step = Math.round(item.progress * 32);
      const key = `${item.kind}:${step}`;
      if (slot.lastKey !== key) {
        drawProgressRing(slot.ctx, item);
        slot.texture.needsUpdate = true;
        slot.lastKey = key;
      }
      slot.sprite.visible = true;
      slot.sprite.position.set(item.x, item.y, item.z);
      slot.sprite.scale.set(0.54, 0.54, 1);
    }

    // 3. Plates & dirty marks on tables
    const tables = deriveTableVisuals(site);
    for (const table of tables) {
      for (const p of table.plates) {
        const slot = this.acquirePlate(plateCount++);
        slot.root.visible = true;
        slot.root.position.set(p.x, p.y, p.z);
        slot.root.rotation.set(p.tilt, 0, p.tilt * 0.5);
        slot.plate.material = p.dirty ? this.dirtyPlateMat : this.cleanPlateMat;
        slot.food.visible = !p.dirty;
        slot.garnish.visible = !p.dirty;
        slot.smudge.visible = p.dirty;
      }
      if (table.dirty && !clearingTableIds.has(table.tableId)) {
        const badge = this.acquireBadge(badgeCount++);
        badge.material = this.dirtyMat;
        badge.visible = true;
        badge.position.set(table.badgeX, table.badgeY, table.badgeZ);
        badge.scale.set(0.46, 0.46, 1);
      }
    }

    // 4. Worn / broken station badges
    const badges = deriveStationBadges(site);
    const pulse = Math.sin((snapshot.tick + alpha) * 0.35) * 0.04;
    for (const item of badges) {
      const overlapsRing = rings.some((r) => Math.hypot(r.x - item.x, r.z - item.z) < 0.35);
      const badge = this.acquireBadge(badgeCount++);
      badge.material = item.state === 'broken' ? this.brokenMat : this.wornMat;
      badge.visible = true;
      badge.position.set(
        item.x + (overlapsRing ? 0.22 : 0),
        item.y + (overlapsRing ? 0.28 : 0) + (item.state === 'broken' ? pulse : 0),
        item.z - (overlapsRing ? 0.22 : 0),
      );
      const size = item.state === 'broken' ? 0.52 : 0.44;
      badge.scale.set(size, size, 1);
    }

    // 5. Floating pay / walkout popups
    const popups = this.popups.sync(snapshot, site, alpha);
    for (const pop of popups) {
      const sprite = this.acquirePopup(popupCount++);
      const texKey = `${pop.tone}:${pop.text}`;
      let texture = this.popupTextures.get(texKey);
      if (!texture) {
        texture = createPopupTexture(pop.text, pop.tone);
        this.popupTextures.set(texKey, texture);
      }
      const mat = sprite.material as SpriteMaterial;
      if (mat.map !== texture) {
        mat.map = texture;
        mat.needsUpdate = true;
      }
      mat.opacity = pop.opacity;
      sprite.visible = true;
      sprite.position.set(pop.x, pop.y, pop.z);
      sprite.scale.set(1.12, 0.39, 1);
    }

    // 6. Selection / hover highlights & Place/Move ghost
    const ghost = evaluatePlacementGhost(snapshot, site, overlay, hoveredTile);
    if (ghost) {
      const { w, h } = footprintSize(ghost.kind, ghost.rotation);
      const gh = ghostHeightFor(ghost.kind);
      this.ghostBox.visible = true;
      this.ghostBox.material = ghost.valid ? this.ghostValidMat : this.ghostInvalidMat;
      this.ghostBox.position.set(ghost.origin.x + w / 2, gh / 2 + 0.02, ghost.origin.y + h / 2);
      this.ghostBox.scale.set(Math.max(0.45, w - 0.14), gh, Math.max(0.45, h - 0.14));

      for (const tile of ghost.tiles) {
        const mesh = this.acquireTileHighlight(tileHighlightCount++);
        mesh.material = ghost.valid ? this.ghostTileValidMat : this.ghostTileInvalidMat;
        mesh.position.set(tile.x + 0.5, 0.015, tile.y + 0.5);
        mesh.visible = true;
      }
      for (const tile of ghost.interactionTiles) {
        if (!site?.grid || tile.x < 0 || tile.y < 0 || tile.x >= site.grid.width || tile.y >= site.grid.height) continue;
        const dot = this.acquireInteractionDot(dotCount++);
        dot.position.set(tile.x + 0.5, 0.018, tile.y + 0.5);
        dot.visible = true;
      }
    } else {
      this.ghostBox.visible = false;
    }

    // Pending move source highlight
    if (overlay?.pendingMoveId && site?.objects[overlay.pendingMoveId]) {
      const movingObj = site.objects[overlay.pendingMoveId]!;
      for (const tile of footprintTilesOf(movingObj)) {
        const mesh = this.acquireTileHighlight(tileHighlightCount++);
        mesh.material = this.moveSourceMat;
        mesh.position.set(tile.x + 0.5, 0.013, tile.y + 0.5);
        mesh.visible = true;
      }
    }

    // Selected tile or selected object footprint
    if (overlay?.selectedTile) {
      const selectedObj = overlay.selectedObjectId ? site?.objects[overlay.selectedObjectId] : undefined;
      const tiles = selectedObj ? footprintTilesOf(selectedObj) : [overlay.selectedTile];
      for (const tile of tiles) {
        const mesh = this.acquireTileHighlight(tileHighlightCount++);
        mesh.material = this.selectMat;
        mesh.position.set(tile.x + 0.5, 0.014, tile.y + 0.5);
        mesh.visible = true;
      }
    }

    // Hovered tile highlight (when not drawing a ghost footprint)
    if (!ghost && hoveredTile && site?.grid) {
      const prepRemove = snapshot.phase === 'prep' && overlay?.panel === 'prepare' && overlay.tool === 'remove';
      const hoveredObj = Object.values(site.objects).find((obj) =>
        footprintTilesOf(obj).some((t) => t.x === hoveredTile.x && t.y === hoveredTile.y),
      );
      const tiles = hoveredObj && (prepRemove || overlay?.tool === 'rotate' || overlay?.tool === 'move')
        ? footprintTilesOf(hoveredObj)
        : [hoveredTile];
      for (const tile of tiles) {
        const mesh = this.acquireTileHighlight(tileHighlightCount++);
        mesh.material = prepRemove && hoveredObj ? this.removeHoverMat : this.hoverMat;
        mesh.position.set(tile.x + 0.5, 0.012, tile.y + 0.5);
        mesh.visible = true;
      }
    }

    // Hide unused pooled visuals
    for (let i = plateCount; i < this.platePool.length; i++) this.platePool[i]!.root.visible = false;
    for (let i = badgeCount; i < this.badgePool.length; i++) this.badgePool[i]!.visible = false;
    for (let i = ringCount; i < this.ringPool.length; i++) this.ringPool[i]!.sprite.visible = false;
    for (let i = popupCount; i < this.popupPool.length; i++) this.popupPool[i]!.visible = false;
    for (let i = tileHighlightCount; i < this.tileHighlightPool.length; i++) this.tileHighlightPool[i]!.visible = false;
    for (let i = dotCount; i < this.interactionDotPool.length; i++) this.interactionDotPool[i]!.visible = false;
  }

  dispose(): void {
    this.popups.reset();
    this.root.clear();
    this.plateGeo.dispose();
    this.foodGeo.dispose();
    this.garnishGeo.dispose();
    this.smudgeGeo.dispose();
    this.cleanPlateMat.dispose();
    this.dirtyPlateMat.dispose();
    this.foodMat.dispose();
    this.garnishMat.dispose();
    this.smudgeMat.dispose();
    this.tilePlane.dispose();
    this.dotPlane.dispose();
    this.unitBox.dispose();
    this.hoverMat.dispose();
    this.selectMat.dispose();
    this.moveSourceMat.dispose();
    this.removeHoverMat.dispose();
    this.ghostValidMat.dispose();
    this.ghostInvalidMat.dispose();
    this.ghostTileValidMat.dispose();
    this.ghostTileInvalidMat.dispose();
    this.interactionDotMat.dispose();
    this.wornTex.dispose();
    this.brokenTex.dispose();
    this.dirtyTex.dispose();
    this.wornMat.dispose();
    this.brokenMat.dispose();
    this.dirtyMat.dispose();
    for (const slot of this.ringPool) {
      slot.texture.dispose();
      slot.material.dispose();
    }
    this.ringPool.length = 0;
    for (const sprite of this.popupPool) sprite.material.dispose();
    this.popupPool.length = 0;
    for (const tex of this.popupTextures.values()) tex.dispose();
    this.popupTextures.clear();
  }

  private acquirePlate(index: number): PlateVisualGroup {
    let slot = this.platePool[index];
    if (!slot) {
      const root = new Group();
      const plate = new Mesh(this.plateGeo, this.cleanPlateMat);
      plate.position.y = 0.018;
      const food = new Mesh(this.foodGeo, this.foodMat);
      food.position.y = 0.055;
      const garnish = new Mesh(this.garnishGeo, this.garnishMat);
      garnish.position.set(0.02, 0.09, -0.01);
      const smudge = new Mesh(this.smudgeGeo, this.smudgeMat);
      smudge.position.set(0.015, 0.038, 0.01);
      root.add(plate, food, garnish, smudge);
      this.root.add(root);
      slot = { root, plate, food, garnish, smudge };
      this.platePool.push(slot);
    }
    return slot;
  }

  private acquireBadge(index: number): Sprite {
    let sprite = this.badgePool[index];
    if (!sprite) {
      sprite = new Sprite(this.wornMat);
      sprite.renderOrder = 6;
      this.badgePool.push(sprite);
      this.root.add(sprite);
    }
    return sprite;
  }

  private acquireRing(index: number): ProgressRingSlot {
    let slot = this.ringPool[index];
    if (!slot) {
      const canvas = document.createElement('canvas');
      canvas.width = 48;
      canvas.height = 48;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Could not draw progress ring');
      const texture = makeTexture(canvas, false);
      const material = new SpriteMaterial({ map: texture, transparent: true, depthTest: false });
      const sprite = new Sprite(material);
      sprite.renderOrder = 7;
      this.root.add(sprite);
      slot = { sprite, canvas, ctx, texture, material, lastKey: '' };
      this.ringPool.push(slot);
    }
    return slot;
  }

  private acquirePopup(index: number): Sprite {
    let sprite = this.popupPool[index];
    if (!sprite) {
      const material = new SpriteMaterial({ transparent: true, depthTest: false });
      sprite = new Sprite(material);
      sprite.renderOrder = 9;
      this.popupPool.push(sprite);
      this.root.add(sprite);
    }
    return sprite;
  }

  private acquireTileHighlight(index: number): Mesh {
    let mesh = this.tileHighlightPool[index];
    if (!mesh) {
      mesh = new Mesh(this.tilePlane, this.hoverMat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.renderOrder = 2;
      this.tileHighlightPool.push(mesh);
      this.root.add(mesh);
    }
    return mesh;
  }

  private acquireInteractionDot(index: number): Mesh {
    let mesh = this.interactionDotPool[index];
    if (!mesh) {
      mesh = new Mesh(this.dotPlane, this.interactionDotMat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.renderOrder = 2;
      this.interactionDotPool.push(mesh);
      this.root.add(mesh);
    }
    return mesh;
  }
}
