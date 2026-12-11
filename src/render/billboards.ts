import {
  CanvasTexture, Group, MathUtils, Mesh, MeshBasicMaterial, NearestFilter,
  PlaneGeometry, Sprite, SpriteMaterial, SRGBColorSpace, type OrthographicCamera,
} from 'three';
import { BALANCE } from '../config/balance';
import type { RoleId } from '../config/recipes';
import type { RestaurantState } from '../empire/types';
import { walkProgress } from '../sim/agents';
import type { SimSnapshot } from '../sim/snapshot';
import { SEA_GLASS, SERVICE_UNIFORM } from './palette';
import type { RestaurantScene } from './sceneObjects';

type Character = RoleId | 'guest';

function characterTexture(character: Character): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 40;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not draw character texture');

  const guest = character === 'guest';
  const { vest, sleeves, bowTie, guestSweater } = SERVICE_UNIFORM;
  const outline = '#403137';
  const skin = guest ? '#efba8e' : '#dcaa81';
  const hair = guest ? '#663d44' : '#59403a';
  const rect = (x: number, y: number, w: number, h: number, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };

  // Shoes, arms and uniform. The head is deliberately larger than the torso.
  rect(9, 31, 14, 6, outline);
  rect(7, 36, 8, 3, outline);
  rect(17, 36, 8, 3, outline);
  rect(9, 35, 5, 2, SEA_GLASS.line);
  rect(18, 35, 5, 2, SEA_GLASS.line);
  rect(8, 24, 16, 10, outline);
  rect(5, 26, 5, 7, outline);
  rect(22, 26, 5, 7, outline);
  rect(6, 26, 4, 4, guest ? guestSweater : sleeves);
  rect(22, 26, 4, 4, guest ? guestSweater : sleeves);
  rect(6, 30, 3, 2, skin);
  rect(23, 30, 3, 2, skin);
  rect(10, 24, 12, 9, guest ? guestSweater : vest);
  if (guest) {
    rect(12, 31, 8, 1, '#dc8c86');
  } else {
    rect(12, 24, 8, 2, sleeves);
    rect(13, 26, 2, 3, bowTie);
    rect(17, 26, 2, 3, bowTie);
    rect(15, 27, 2, 1, bowTie);
    rect(16, 30, 1, 1, SEA_GLASS.highlight);
    if (character === 'cleaner') rect(19, 29, 2, 2, SEA_GLASS.kitchen[1]);
  }

  // Stepped silhouette, side-parted hair, and a low pixel-art face.
  rect(9, 5, 15, 21, outline);
  rect(6, 8, 21, 15, outline);
  rect(5, 12, 23, 7, outline);
  rect(8, 9, 17, 13, hair);
  rect(10, 6, 13, 8, hair);
  rect(11, 7, 8, 2, guest ? '#956563' : '#8b6252');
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
  if (character === 'chef') {
    rect(8, 3, 16, 8, outline);
    rect(10, 1, 12, 8, outline);
    rect(9, 4, 14, 5, sleeves);
    rect(11, 2, 10, 5, sleeves);
    rect(9, 8, 14, 2, SEA_GLASS.kitchen[0]);
  } else if (guest) {
    rect(22, 11, 3, 2, bowTie);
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

export class Billboards {
  readonly root = new Group();
  private readonly people: Sprite[] = [];
  private readonly bars: Array<{ root: Group; fill: Mesh }> = [];
  private readonly costumes = new Map<Character, SpriteMaterial>();
  private readonly quad = new PlaneGeometry(1, 1);
  private readonly frame = new MeshBasicMaterial({ color: SEA_GLASS.line });
  private readonly track = new MeshBasicMaterial({ color: SEA_GLASS.cream });
  private readonly amber = new MeshBasicMaterial({ color: SERVICE_UNIFORM.patienceBar });
  private personCount = 0;
  private barCount = 0;

  sync(
    snapshot: SimSnapshot, site: Readonly<RestaurantState> | undefined, layout: RestaurantScene,
    camera: OrthographicCamera, alpha: number,
  ): void {
    this.personCount = 0;
    this.barCount = 0;
    if (site?.grid) {
      for (const member of Object.values(snapshot.staff)) {
        if (!member.tile) continue;
        const { x, y } = member.tile;
        // Mid-stride toward the next path tile at the role's walk speed; a blocked step holds still.
        const next = member.travel?.blockedTicks === 0 ? member.travel.path[0] : undefined;
        const t = next ? walkProgress(member, alpha) : 0;
        this.person(
          member.role,
          MathUtils.lerp(x, next?.x ?? x, t) + 0.5, 0.02,
          MathUtils.lerp(y, next?.y ?? y, t) + 0.5,
          1.31,
        );
      }

      const positionsInQueue = new Map(snapshot.service.queue.map((id, i) => [id, i]));
      for (const party of Object.values(snapshot.service.parties)) {
        if (party.status === 'paid' || party.status === 'left') continue;
        const table = party.tableId === null ? undefined : layout.tables.get(party.tableId);
        const patience = 1 - (snapshot.tick + alpha - party.arrivedTick) / (BALANCE.patienceSeconds * snapshot.tickHz);
        const waiting = party.servedTick === null && party.status !== 'eating' && patience > 0;
        if (table) {
          for (const seat of table.seats.slice(0, party.size)) {
            const { x, y, z } = layout.seatPosition(table.root, seat);
            this.person('guest', x, y, z, 0.99);
          }
          const { x, z } = table.root.position;
          if (waiting) this.bar(camera, x, 2.05, z, patience);
        } else {
          const tile = party.tableId === null
            ? layout.queueTiles[positionsInQueue.get(party.id) ?? -1]
            : site.tables[party.tableId]?.interactionTile;
          if (!tile) continue;
          this.person('guest', tile.x + 0.5, 0.02, tile.y + 0.5, 1.16);
          if (waiting) this.bar(camera, tile.x + 0.5, 1.58, tile.y + 0.5, patience);
        }
      }
    }
    for (let i = this.personCount; i < this.people.length; i++) this.people[i]!.visible = false;
    for (let i = this.barCount; i < this.bars.length; i++) this.bars[i]!.root.visible = false;
  }

  dispose(): void {
    this.root.clear();
    for (const material of this.costumes.values()) {
      material.map?.dispose();
      material.dispose();
    }
    this.quad.dispose();
    this.frame.dispose();
    this.track.dispose();
    this.amber.dispose();
  }

  private person(character: Character, x: number, y: number, z: number, height: number): void {
    let material = this.costumes.get(character);
    if (!material) {
      material = new SpriteMaterial({ map: characterTexture(character), alphaTest: 0.5, transparent: false });
      this.costumes.set(character, material);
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
      const frame = new Mesh(this.quad, this.frame);
      const track = new Mesh(this.quad, this.track);
      const fill = new Mesh(this.quad, this.amber);
      frame.scale.set(BAR_WIDTH + 0.06, 0.145, 1);
      track.scale.set(BAR_WIDTH, 0.088, 1);
      track.position.z = 0.006;
      fill.position.z = 0.012;
      root.add(frame, track, fill);
      this.root.add(root);
      bar = { root, fill };
      this.bars.push(bar);
    }
    const width = BAR_WIDTH * Math.min(1, patience);
    bar.root.visible = true;
    bar.root.position.set(x, y, z);
    bar.root.quaternion.copy(camera.quaternion);
    bar.fill.scale.set(width, 0.088, 1);
    bar.fill.position.x = (width - BAR_WIDTH) / 2;
  }
}
