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
  { sweater: '#a34753', trim: '#dc8c86', hair: '#663d44', hairHighlight: '#956563', skin: '#efba8e', accessory: '#ebac9d' },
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

function characterTexture(spec: CharacterSpec): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 40;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not draw character texture');

  if (spec.facing === -1) {
    ctx.translate(32, 0);
    ctx.scale(-1, 1);
  }
  const guest = spec.kind === 'guest';
  const sitting = guest && spec.pose === 'sitting';
  if (sitting) ctx.translate(0, 5);
  const palette = GUEST_VARIANTS[spec.variant % GUEST_VARIANTS.length]!;
  const { vest, sleeves, bowTie } = SERVICE_UNIFORM;
  const outline = '#403137';
  const skin = guest ? palette.skin : '#dcaa81';
  const hair = guest ? palette.hair : spec.kind === 'cleaner' ? '#4a3a37' : '#59403a';
  const hairHi = guest ? palette.hairHighlight : '#8b6252';

  const rect = (x: number, y: number, w: number, h: number, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };

  // Cleaner mop/broom peeking over back shoulder so the role reads instantly at any zoom.
  if (spec.kind === 'cleaner') {
    rect(23, 5, 3, 27, outline);
    rect(24, 6, 1, 25, SEA_GLASS.wood[1]);
    rect(21, 2, 7, 5, outline);
    rect(22, 3, 5, 3, SEA_GLASS.floor[0]);
    rect(22, 5, 5, 1, SEA_GLASS.seam);
  }

  // Lower body: standing shoes/legs vs tucked seated lap.
  if (sitting) {
    rect(8, 30, 16, 5, outline);
    rect(9, 31, 14, 3, SEA_GLASS.line);
    rect(10, 32, 5, 2, '#5a6e70');
    rect(17, 32, 5, 2, '#5a6e70');
  } else {
    rect(9, 31, 14, 6, outline);
    rect(7, 36, 8, 3, outline);
    rect(17, 36, 8, 3, outline);
    rect(9, 35, 5, 2, SEA_GLASS.line);
    rect(18, 35, 5, 2, SEA_GLASS.line);
  }

  // Torso, arms, and role/guest outfit.
  rect(8, 24, 16, 10, outline);
  rect(5, 26, 5, 7, outline);
  rect(22, 26, 5, 7, outline);

  if (guest) {
    rect(6, 26, 4, 4, palette.sweater);
    rect(22, 26, 4, 4, palette.sweater);
    rect(6, 30, 3, 2, skin);
    rect(23, 30, 3, 2, skin);
    rect(10, 24, 12, 9, palette.sweater);
    rect(12, 24, 8, 2, palette.trim);
    rect(11, 30, 10, 1, palette.trim);
  } else if (spec.kind === 'chef') {
    // Double-breasted cream chef jacket + coral neckerchief + dark teal apron waist.
    rect(6, 26, 4, 4, sleeves);
    rect(22, 26, 4, 4, sleeves);
    rect(6, 30, 3, 2, skin);
    rect(23, 30, 3, 2, skin);
    rect(10, 24, 12, 9, sleeves);
    rect(12, 24, 8, 2, bowTie);
    rect(14, 26, 1, 1, outline);
    rect(17, 26, 1, 1, outline);
    rect(14, 28, 1, 1, outline);
    rect(17, 28, 1, 1, outline);
    rect(10, 30, 12, 3, vest);
  } else if (spec.kind === 'cleaner') {
    // Sea-glass utility overalls over cream tee + warm yellow utility gloves.
    rect(6, 26, 4, 4, sleeves);
    rect(22, 26, 4, 4, sleeves);
    rect(6, 30, 3, 2, '#f0c46c');
    rect(23, 30, 3, 2, '#f0c46c');
    rect(10, 24, 12, 9, sleeves);
    rect(10, 27, 12, 6, SEA_GLASS.metal[1]);
    rect(11, 24, 2, 4, SEA_GLASS.metal[1]);
    rect(19, 24, 2, 4, SEA_GLASS.metal[1]);
    rect(11, 27, 2, 1, '#f0c46c');
    rect(19, 27, 2, 1, '#f0c46c');
    rect(13, 29, 6, 3, SEA_GLASS.kitchen[1]);
  } else {
    // Waiter: Service Uniform dark teal vest, cream sleeves, coral bow tie.
    rect(6, 26, 4, 4, sleeves);
    rect(22, 26, 4, 4, sleeves);
    rect(6, 30, 3, 2, skin);
    rect(23, 30, 3, 2, skin);
    rect(10, 24, 12, 9, vest);
    rect(12, 24, 8, 2, sleeves);
    rect(13, 26, 2, 3, bowTie);
    rect(17, 26, 2, 3, bowTie);
    rect(15, 27, 2, 1, bowTie);
    rect(16, 30, 1, 1, SEA_GLASS.highlight);
  }

  // Stepped chibi head silhouette, hair, and expressive pixel face.
  rect(9, 5, 15, 21, outline);
  rect(6, 8, 21, 15, outline);
  rect(5, 12, 23, 7, outline);
  rect(8, 9, 17, 13, hair);
  rect(10, 6, 13, 8, hair);
  rect(11, 7, 8, 2, hairHi);
  rect(9, 16, 15, 6, skin);
  rect(11, 13, 11, 11, skin);
  rect(13, 11, 8, 4, skin);
  rect(7, 17, 4, 4, skin);
  rect(22, 17, 4, 4, skin);
  rect(12, 23, 9, 2, '#ba7c63');
  rect(11, 16, 2, 3, outline);
  rect(19, 16, 2, 3, outline);
  rect(9, 20, 3, 1, '#d78878');
  rect(21, 20, 3, 1, '#d78878');
  rect(15, 21, 3, 1, '#975855');

  // Role headwear / guest hair accessory.
  if (spec.kind === 'chef') {
    rect(8, 3, 16, 8, outline);
    rect(10, 1, 12, 8, outline);
    rect(9, 4, 14, 5, sleeves);
    rect(11, 2, 10, 5, sleeves);
    rect(9, 8, 14, 2, SEA_GLASS.kitchen[0]);
  } else if (spec.kind === 'cleaner') {
    // Sea-glass bandana with side knot
    rect(7, 7, 19, 5, outline);
    rect(8, 8, 17, 3, SEA_GLASS.metal[1]);
    rect(10, 8, 13, 1, SEA_GLASS.kitchen[1]);
    rect(4, 9, 4, 3, outline);
    rect(5, 10, 2, 2, SEA_GLASS.cream);
  } else if (guest) {
    rect(22, 11, 3, 2, palette.accessory);
  } else {
    rect(8, 9, 17, 3, vest);
    rect(10, 9, 13, 1, SEA_GLASS.kitchen[1]);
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
        const tiles = party.guestTiles ?? [];
        const lead = tiles[0];
        if (!lead) continue;
        const patience = 1 - (snapshot.tick + clampedAlpha - party.arrivedTick) / (BALANCE.patienceSeconds * snapshot.tickHz);
        if (party.servedTick === null && party.status !== 'eating' && patience > 0) {
          const visual = partyCenter.get(party.id);
          const bx = visual ? visual.x / visual.count : lead.x + 0.5;
          const bz = visual ? visual.z / visual.count : lead.y + 0.5;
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
