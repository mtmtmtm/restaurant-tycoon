import {
  CanvasTexture, Group, Mesh, MeshBasicMaterial, NearestFilter,
  PlaneGeometry, Sprite, SpriteMaterial, SRGBColorSpace, type OrthographicCamera,
} from 'three';
import { BALANCE } from '../config/balance';
import type { RoleId } from '../config/recipes';
import type { RestaurantState } from '../empire/types';
import { staffRenderPosition, walkProgress } from '../sim/agents';
import type { SimSnapshot } from '../sim/snapshot';
import type { EntityId } from '../sim/types';
import { GuestMotionTracker, patienceColor, screenFacing } from './floorState';
import { SEA_GLASS, SERVICE_UNIFORM } from './palette';
import { createContactShadowTexture } from './sceneObjects';

interface GuestPalette {
  sweater: string;
  trim: string;
  hair: string;
  hairHighlight: string;
  skin: string;
  accessory: string;
}

const GUEST_VARIANTS: readonly GuestPalette[] = [
  { sweater: '#a05266', trim: '#e7a093', hair: '#563946', hairHighlight: '#936167', skin: '#efba8e', accessory: '#e7a093' },
  { sweater: '#5f9174', trim: '#fff7de', hair: '#47342e', hairHighlight: '#76584d', skin: '#e2ab82', accessory: '#e8ddc7' },
  { sweater: '#c77558', trim: '#f0d6b0', hair: '#85583a', hairHighlight: '#b07f57', skin: '#f2c59f', accessory: '#e0a23a' },
  { sweater: '#4c6f82', trim: '#ebac9d', hair: '#3c3642', hairHighlight: '#675e70', skin: '#d69f78', accessory: '#ebac9d' },
  { sweater: '#cf9b42', trim: '#fff7de', hair: '#763f35', hairHighlight: '#a56050', skin: '#efba8e', accessory: '#fff7de' },
  { sweater: '#7c5373', trim: '#aecbc3', hair: '#b88b5a', hairHighlight: '#dcb57e', skin: '#f3c9a6', accessory: '#9dbfba' },
];

type Pose = 'standing' | 'sitting';

interface CharacterSpec {
  kind: RoleId | 'guest';
  variant: number;
  pose: Pose;
  facing: 1 | -1;
}

function costumeKey(spec: CharacterSpec): string {
  return `${spec.kind}:${spec.variant}:${spec.pose}:${spec.facing}`;
}

/**
 * Procedural P · Service Uniform chibi (art-style-samples-codex-chibi option P).
 * Larger canvas + oversized head so staff read like the approved sample, not box stubs.
 */
function characterTexture(spec: CharacterSpec): CanvasTexture {
  const W = 48;
  const H = 60;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not draw character texture');

  if (spec.facing === -1) {
    ctx.translate(W, 0);
    ctx.scale(-1, 1);
  }
  const guest = spec.kind === 'guest';
  const sitting = guest && spec.pose === 'sitting';
  const palette = GUEST_VARIANTS[spec.variant % GUEST_VARIANTS.length]!;
  const u = SERVICE_UNIFORM;
  const outline = '#38323b';
  const skin = guest ? palette.skin : u.skin;
  const skinShade = guest ? '#d09273' : u.skinShade;
  const hair = guest ? palette.hair : spec.kind === 'cleaner' ? '#3a3035' : u.hair;
  const hairHi = guest ? palette.hairHighlight : u.hairLight;
  const trousers = guest ? '#5a596b' : u.trousers;
  const shoes = guest ? '#8b8592' : u.shoes;

  const rect = (x: number, y: number, w: number, h: number, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };

  // Waiter serving tray (sample P always shows a tray with the standing waiter).
  if (spec.kind === 'waiter' && !sitting) {
    rect(2, 28, 14, 3, outline);
    rect(3, 28, 12, 2, SEA_GLASS.metal[0]);
    rect(5, 25, 7, 3, outline);
    rect(6, 25, 5, 2, SEA_GLASS.cream);
    rect(7, 24, 3, 2, SEA_GLASS.fabric[1]);
    rect(12, 22, 4, 6, outline);
    rect(13, 22, 2, 5, SEA_GLASS.wall[2]);
    rect(13, 22, 2, 3, SEA_GLASS.cream);
  }

  // Cleaner mop over the shoulder.
  if (spec.kind === 'cleaner') {
    rect(36, 8, 4, 40, outline);
    rect(37, 9, 2, 38, SEA_GLASS.wood[1]);
    rect(33, 4, 10, 7, outline);
    rect(34, 5, 8, 5, SEA_GLASS.floor[0]);
    rect(34, 8, 8, 1, SEA_GLASS.seam);
  }

  // Legs / seated lap — short chibi body under a large head.
  if (sitting) {
    rect(14, 44, 22, 8, outline);
    rect(15, 45, 20, 6, trousers);
    rect(12, 50, 8, 3, shoes);
    rect(26, 49, 6, 3, shoes);
  } else {
    rect(16, 44, 16, 10, outline);
    rect(17, 45, 14, 8, trousers);
    rect(14, 52, 9, 4, outline);
    rect(25, 52, 9, 4, outline);
    rect(15, 53, 7, 2, shoes);
    rect(26, 53, 7, 2, shoes);
  }

  // Torso + arms.
  rect(15, 30, 18, 16, outline);
  rect(10, 32, 7, 12, outline);
  rect(31, 32, 7, 12, outline);

  if (guest) {
    rect(11, 33, 5, 6, palette.sweater);
    rect(32, 33, 5, 6, palette.sweater);
    rect(11, 39, 4, 3, skin);
    rect(33, 39, 4, 3, skin);
    rect(16, 31, 16, 13, palette.sweater);
    rect(18, 31, 12, 3, palette.trim);
    rect(17, 41, 14, 2, palette.trim);
    rect(28, 33, 3, 10, '#783d53');
  } else if (spec.kind === 'chef') {
    rect(11, 33, 5, 6, u.sleeves);
    rect(32, 33, 5, 6, u.sleeves);
    rect(11, 39, 4, 3, skin);
    rect(33, 39, 4, 3, skin);
    rect(16, 31, 16, 13, u.sleeves);
    rect(18, 31, 12, 3, u.bowTie);
    rect(20, 34, 2, 2, outline);
    rect(26, 34, 2, 2, outline);
    rect(20, 38, 2, 2, outline);
    rect(26, 38, 2, 2, outline);
    rect(16, 40, 16, 4, u.vest);
  } else if (spec.kind === 'cleaner') {
    rect(11, 33, 5, 6, u.sleeves);
    rect(32, 33, 5, 6, u.sleeves);
    rect(11, 39, 4, 3, '#f0c46c');
    rect(33, 39, 4, 3, '#f0c46c');
    rect(16, 31, 16, 13, u.sleeves);
    rect(16, 36, 16, 8, SEA_GLASS.metal[1]);
    rect(17, 31, 3, 6, SEA_GLASS.metal[1]);
    rect(28, 31, 3, 6, SEA_GLASS.metal[1]);
    rect(18, 37, 3, 2, '#f0c46c');
    rect(27, 37, 3, 2, '#f0c46c');
    rect(20, 39, 8, 3, SEA_GLASS.kitchen[1]);
  } else {
    // Waiter P: cream shirt, deep vest, coral bow, sleeve shade.
    rect(11, 33, 5, 6, u.sleeves);
    rect(32, 33, 5, 6, u.sleeveShade);
    rect(11, 39, 4, 3, skin);
    rect(33, 39, 4, 3, skin);
    rect(16, 31, 16, 14, u.sleeves);
    rect(28, 32, 4, 12, u.sleeveShade);
    rect(17, 32, 14, 12, u.vest);
    rect(18, 31, 8, 3, u.sleeves);
    rect(19, 34, 4, 4, u.bowTie);
    rect(25, 34, 4, 4, u.bowTie);
    rect(22, 35, 4, 2, u.bowTie);
    rect(23, 39, 2, 2, SEA_GLASS.highlight);
    rect(20, 42, 2, 1, SEA_GLASS.highlight);
  }

  // Oversized chibi head (option P proportions).
  const hx = 10;
  const hy = sitting ? 4 : 2;
  rect(hx + 2, hy + 6, 24, 24, outline);
  rect(hx, hy + 10, 28, 16, outline);
  rect(hx + 4, hy + 4, 20, 8, outline);
  rect(hx + 3, hy + 8, 22, 18, hair);
  rect(hx + 5, hy + 5, 18, 10, hair);
  rect(hx + 7, hy + 6, 12, 4, hairHi);
  rect(hx + 5, hy + 14, 18, 12, skin);
  rect(hx + 7, hy + 12, 14, 14, skin);
  rect(hx + 9, hy + 10, 10, 6, skin);
  rect(hx + 3, hy + 18, 5, 5, skin);
  rect(hx + 20, hy + 18, 5, 5, skin);
  rect(hx + 18, hy + 16, 6, 8, skinShade);
  rect(hx + 8, hy + 24, 12, 3, skinShade);
  // Eyes, blush, smile (sample P face).
  rect(hx + 8, hy + 16, 3, 4, outline);
  rect(hx + 17, hy + 16, 3, 4, outline);
  rect(hx + 18, hy + 17, 1, 1, u.sleeves);
  rect(hx + 6, hy + 20, 4, 2, '#c77e6b');
  rect(hx + 18, hy + 20, 4, 2, '#c77e6b');
  rect(hx + 12, hy + 21, 5, 2, '#914e50');
  rect(hx + 13, hy + 23, 2, 1, '#914e50');

  if (spec.kind === 'chef') {
    rect(hx + 2, hy + 1, 24, 10, outline);
    rect(hx + 5, hy - 1, 18, 10, outline);
    rect(hx + 3, hy + 2, 22, 7, u.sleeves);
    rect(hx + 6, hy, 16, 7, u.sleeves);
    rect(hx + 3, hy + 8, 22, 3, SEA_GLASS.kitchen[0]);
  } else if (spec.kind === 'cleaner') {
    rect(hx + 1, hy + 7, 26, 7, outline);
    rect(hx + 2, hy + 8, 24, 5, SEA_GLASS.metal[1]);
    rect(hx + 5, hy + 8, 18, 2, SEA_GLASS.kitchen[1]);
    rect(hx - 2, hy + 9, 5, 4, outline);
    rect(hx - 1, hy + 10, 3, 2, SEA_GLASS.cream);
  } else if (guest) {
    rect(hx + 22, hy + 11, 4, 3, palette.accessory);
  } else {
    // Waiter vest headband from sample P.
    rect(hx + 3, hy + 7, 22, 5, outline);
    rect(hx + 4, hy + 8, 20, 3, u.vest);
    rect(hx + 5, hy + 8, 18, 2, u.sleeveShade);
    rect(hx + 6, hy + 9, 16, 1, u.sleeves);
  }

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = texture.magFilter = NearestFilter;
  return texture;
}

const BAR_WIDTH = 0.86;

interface PatienceBarSlot {
  root: Group;
  fill: Mesh;
  fillMat: MeshBasicMaterial;
}

export class Billboards {
  readonly root = new Group();
  private readonly guests = new GuestMotionTracker();
  private readonly staffFacing = new Map<EntityId, 1 | -1>();
  private readonly people: Sprite[] = [];
  private readonly shadows: Mesh[] = [];
  private readonly bars: PatienceBarSlot[] = [];
  private readonly costumes = new Map<string, SpriteMaterial>();
  private readonly quad = new PlaneGeometry(1, 1);
  private readonly shadowTex = createContactShadowTexture();
  private readonly shadowMat = new MeshBasicMaterial({
    map: this.shadowTex,
    transparent: true,
    depthWrite: false,
  });
  private readonly frame = new MeshBasicMaterial({ color: SEA_GLASS.line });
  private readonly track = new MeshBasicMaterial({ color: SEA_GLASS.cream });
  private personCount = 0;
  private shadowCount = 0;
  private barCount = 0;

  sync(
    snapshot: SimSnapshot,
    site: Readonly<RestaurantState> | undefined,
    camera: OrthographicCamera,
    alpha: number,
  ): void {
    this.personCount = 0;
    this.shadowCount = 0;
    this.barCount = 0;
    const grid = site?.grid;
    const running = snapshot.phase === 'service' || snapshot.phase === 'closing';
    const clampedAlpha = running ? alpha : 0;

    if (grid) {
      // Staff sprites with walk bob, horizontal facing flip, and ground shadows.
      for (const member of Object.values(snapshot.staff)) {
        const at = staffRenderPosition(member, clampedAlpha);
        if (!at) continue;
        let facing = this.staffFacing.get(member.id) ?? 1;
        const next = member.travel?.path[0];
        let bob = 0;
        if (next && member.tile) {
          facing = screenFacing(next.x - member.tile.x, next.y - member.tile.y, facing);
          this.staffFacing.set(member.id, facing);
          if (member.travel && member.travel.blockedTicks === 0) {
            const t = walkProgress(member, clampedAlpha);
            bob = Math.abs(Math.sin(t * Math.PI)) * 0.085;
          }
        }
        const x = at.x + 0.5;
        const z = at.y + 0.5;
        this.shadow(x, z, 0.72 - bob * 0.8);
        this.person(
          { kind: member.role, variant: 0, pose: 'standing', facing },
          x,
          0.02 + bob,
          z,
          1.31,
        );
      }

      // Guests with smooth arrival/seating/exit lerp, variants, sitting pose, and shadows.
      const guestVisuals = this.guests.sync(snapshot, site, clampedAlpha);
      const partyCenter = new Map<EntityId, { x: number; z: number; count: number }>();
      for (const g of guestVisuals) {
        if (!g.departing) {
          const acc = partyCenter.get(g.partyId) ?? { x: 0, z: 0, count: 0 };
          acc.x += g.x;
          acc.z += g.z;
          acc.count += 1;
          partyCenter.set(g.partyId, acc);
        }
        if (!g.seated) this.shadow(g.x, g.z, 0.64 - g.bob * 0.7);
        this.person(
          { kind: 'guest', variant: g.variant, pose: g.seated ? 'sitting' : 'standing', facing: g.facing },
          g.x,
          g.y,
          g.z,
          g.seated ? 0.96 : 1.16,
        );
      }

      // Camera-facing patience bars transitioning amber → orange → red.
      for (const party of Object.values(snapshot.service.parties)) {
        const patience = 1 - (snapshot.tick + clampedAlpha - party.arrivedTick) / (BALANCE.patienceSeconds * snapshot.tickHz);
        if (party.servedTick === null && party.status !== 'eating' && patience > 0) {
          const visual = partyCenter.get(party.id);
          const lead = party.guestTiles?.[0];
          if (!visual && !lead) continue;
          const bx = visual ? visual.x / visual.count : lead!.x + 0.5;
          const bz = visual ? visual.z / visual.count : lead!.y + 0.5;
          this.bar(camera, bx, 1.56, bz, patience);
        }
      }
    }

    for (let i = this.personCount; i < this.people.length; i++) this.people[i]!.visible = false;
    for (let i = this.shadowCount; i < this.shadows.length; i++) this.shadows[i]!.visible = false;
    for (let i = this.barCount; i < this.bars.length; i++) this.bars[i]!.root.visible = false;
  }

  dispose(): void {
    this.guests.reset();
    this.staffFacing.clear();
    this.root.clear();
    for (const material of this.costumes.values()) {
      material.map?.dispose();
      material.dispose();
    }
    this.costumes.clear();
    for (const bar of this.bars) bar.fillMat.dispose();
    this.bars.length = 0;
    this.people.length = 0;
    this.shadows.length = 0;
    this.quad.dispose();
    this.shadowMat.dispose();
    this.shadowTex.dispose();
    this.frame.dispose();
    this.track.dispose();
  }

  private shadow(x: number, z: number, size: number): void {
    const index = this.shadowCount++;
    let mesh = this.shadows[index];
    if (!mesh) {
      mesh = new Mesh(this.quad, this.shadowMat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.renderOrder = 1;
      this.shadows.push(mesh);
      this.root.add(mesh);
    }
    mesh.visible = true;
    mesh.position.set(x, 0.006, z);
    mesh.scale.set(size, size * 0.84, 1);
  }

  private person(spec: CharacterSpec, x: number, y: number, z: number, height: number): void {
    const key = costumeKey(spec);
    let material = this.costumes.get(key);
    if (!material) {
      material = new SpriteMaterial({ map: characterTexture(spec), alphaTest: 0.5, transparent: false });
      this.costumes.set(key, material);
    }
    const index = this.personCount++;
    let sprite = this.people[index];
    if (!sprite) {
      sprite = new Sprite(material);
      sprite.center.set(0.5, 0);
      this.people.push(sprite);
      this.root.add(sprite);
    }
    sprite.material = material;
    sprite.visible = true;
    sprite.position.set(x, y, z);
    sprite.scale.set(height * 0.8, height, 1);
  }

  private bar(camera: OrthographicCamera, x: number, y: number, z: number, patience: number): void {
    const index = this.barCount++;
    let bar = this.bars[index];
    if (!bar) {
      const root = new Group();
      const fillMat = new MeshBasicMaterial({ color: SERVICE_UNIFORM.patienceBar });
      const frame = new Mesh(this.quad, this.frame);
      const track = new Mesh(this.quad, this.track);
      const fill = new Mesh(this.quad, fillMat);
      frame.scale.set(BAR_WIDTH + 0.06, 0.145, 1);
      track.scale.set(BAR_WIDTH, 0.088, 1);
      track.position.z = 0.006;
      fill.position.z = 0.012;
      root.add(frame, track, fill);
      root.renderOrder = 8;
      this.root.add(root);
      bar = { root, fill, fillMat };
      this.bars.push(bar);
    }
    const clamped = Math.max(0, Math.min(1, patience));
    const width = BAR_WIDTH * clamped;
    bar.fillMat.color.set(patienceColor(clamped));
    bar.root.visible = true;
    bar.root.position.set(x, y, z);
    bar.root.quaternion.copy(camera.quaternion);
    bar.fill.scale.set(width, 0.088, 1);
    bar.fill.position.x = (width - BAR_WIDTH) / 2;
  }
}
