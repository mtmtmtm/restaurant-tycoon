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

export interface GuestPalette {
  sweater: string;
  sweaterShade: string;
  trim: string;
  hair: string;
  hairHighlight: string;
  skin: string;
  accessory: string;
}

/** Guest sweaters; variant 0 is the approved P sample's rose sweater. */
export const GUEST_VARIANTS: readonly GuestPalette[] = [
  { sweater: '#a05266', sweaterShade: '#783d53', trim: '#e7a093', hair: '#563946', hairHighlight: '#936167', skin: '#efba8e', accessory: '#e7a093' },
  { sweater: '#5f9174', sweaterShade: '#476e5a', trim: '#fff7de', hair: '#47342e', hairHighlight: '#76584d', skin: '#e2ab82', accessory: '#e8ddc7' },
  { sweater: '#c77558', sweaterShade: '#9a5644', trim: '#f0d6b0', hair: '#85583a', hairHighlight: '#b07f57', skin: '#f2c59f', accessory: '#e0a23a' },
  { sweater: '#4c6f82', sweaterShade: '#385365', trim: '#ebac9d', hair: '#3c3642', hairHighlight: '#675e70', skin: '#d69f78', accessory: '#ebac9d' },
  { sweater: '#cf9b42', sweaterShade: '#a07432', trim: '#fff7de', hair: '#763f35', hairHighlight: '#a56050', skin: '#efba8e', accessory: '#fff7de' },
  { sweater: '#7c5373', sweaterShade: '#5d3e57', trim: '#aecbc3', hair: '#b88b5a', hairHighlight: '#dcb57e', skin: '#f3c9a6', accessory: '#9dbfba' },
];

type Pose = 'standing' | 'sitting';

export interface CharacterSpec {
  kind: RoleId | 'guest';
  variant: number;
  pose: Pose;
  facing: 1 | -1;
}

function costumeKey(spec: CharacterSpec): string {
  return `${spec.kind}:${spec.variant}:${spec.pose}:${spec.facing}`;
}

// ---------------------------------------------------------------------------
// Pixel plotting — ported from art-style-samples-codex-chibi.html (treatment P).
// ---------------------------------------------------------------------------

/** Fills a whole-pixel rectangle. Both canvas contexts and test rasters implement this. */
export type Plot = (x: number, y: number, w: number, h: number, color: string) => void;
type Point = readonly [number, number];

/** Scan-converts a polygon so every edge is a staircase of whole pixels. */
export function polygon(plot: Plot, points: readonly Point[], color: string): void {
  const heights = points.map(([, y]) => y);
  const top = Math.floor(Math.min(...heights));
  const bottom = Math.max(...heights);
  for (let row = top; row < bottom; row++) {
    const intersections: number[] = [];
    const mid = row + 0.5;
    for (let i = 0; i < points.length; i++) {
      const [ax, ay] = points[i]!;
      const [bx, by] = points[(i + 1) % points.length]!;
      if ((ay <= mid && by > mid) || (by <= mid && ay > mid)) {
        intersections.push(ax + (mid - ay) * (bx - ax) / (by - ay));
      }
    }
    intersections.sort((a, b) => a - b);
    for (let i = 0; i + 1 < intersections.length; i += 2) {
      const left = Math.ceil(intersections[i]! - 0.5);
      const right = Math.ceil(intersections[i + 1]! - 0.5);
      if (right > left) plot(left, row, right - left, 1, color);
    }
  }
}

/** Plots a symbol grid; `.` is transparent. */
export function sprite(plot: Plot, x: number, y: number, rows: readonly string[], colors: Record<string, string>): void {
  rows.forEach((row, dy) => [...row].forEach((symbol, dx) => {
    if (symbol !== '.') plot(x + dx, y + dy, 1, 1, colors[symbol]!);
  }));
}

// ---------------------------------------------------------------------------
// P · Service Uniform characters.
// ---------------------------------------------------------------------------

export const CHARACTER_WIDTH = 52;
export const CHARACTER_HEIGHT = 52;
const ANCHOR_X = 26;
const BASELINE_Y = 49;

const P = {
  outline: '#38323b',
  headWidth: 25,
  headHeight: 23,
  body: { seated: 17, standing: 20, guestWidth: 16, staffWidth: 18 },
  head: {
    outer: [[0, 9], [1, 6], [4, 3], [8, 1], [15, 0], [20, 2], [23, 5], [24, 8], [24, 15], [22, 18], [18, 21], [14, 22], [7, 22], [3, 20], [1, 16]],
    hair: [[1, 9], [3, 5], [8, 2], [15, 1], [19, 3], [22, 6], [23, 9], [23, 15], [21, 17], [18, 20], [14, 21], [7, 21], [3, 18]],
    glint: [[3, 7], [6, 4], [12, 2], [16, 2], [19, 4], [14, 4], [10, 6], [6, 8]],
    face: [[2, 10], [7, 10], [12, 8], [16, 7], [16, 9], [18, 11], [20, 11], [22, 14], [21, 17], [18, 19], [14, 21], [7, 21], [4, 19], [2, 16]],
    lock: [[17, 6], [21, 7], [22, 11], [21, 13], [18, 13], [18, 16], [17, 17], [16, 13], [17, 11]],
  },
} as const;

interface Colors {
  skin: string; skinShade: string; blush: string; smile: string; eye: string;
  hair: string; hairLight: string; shirt: string; shirtShade: string;
  vest: string; trim: string; trousers: string; shoe: string; accessory: string;
}

const U = SERVICE_UNIFORM;
const STAFF_COLORS: Colors = {
  skin: U.skin, skinShade: U.skinShade, blush: '#c77e6b', smile: '#914e50', eye: '#3a3035',
  hair: U.hair, hairLight: U.hairLight, shirt: U.sleeves, shirtShade: U.sleeveShade,
  vest: U.vest, trim: U.bowTie, trousers: U.trousers, shoe: U.shoes, accessory: U.bowTie,
};
const GLOVE = '#f0c46c';
const GLOVE_SHADE = '#c99a45';

function colorsFor(spec: CharacterSpec): Colors {
  if (spec.kind === 'guest') {
    const v = GUEST_VARIANTS[((spec.variant % GUEST_VARIANTS.length) + GUEST_VARIANTS.length) % GUEST_VARIANTS.length]!;
    return {
      skin: v.skin, skinShade: '#d09273', blush: '#db8e79', smile: '#a85d63', eye: '#3a3035',
      hair: v.hair, hairLight: v.hairHighlight, shirt: v.sweater, shirtShade: v.sweaterShade,
      vest: v.sweaterShade, trim: v.trim, trousers: '#5a596b', shoe: '#8b8592', accessory: v.accessory,
    };
  }
  if (spec.kind === 'chef') {
    return { ...STAFF_COLORS, hair: '#5a3c34', hairLight: '#8c6250', vest: U.vest, trousers: '#43444d' };
  }
  if (spec.kind === 'cleaner') {
    return {
      ...STAFF_COLORS, hair: '#3a3035', hairLight: '#675e70', skin: '#e2ab82', skinShade: '#bd8062',
      vest: SEA_GLASS.metal[1], trim: SEA_GLASS.kitchen[1], trousers: SEA_GLASS.metal[1], shoe: '#5a5552',
    };
  }
  return STAFF_COLORS;
}

/**
 * Draws one character in the P · Service Uniform style onto a
 * CHARACTER_WIDTH x CHARACTER_HEIGHT pixel grid. `plot` must already apply
 * any horizontal flip; geometry here always faces the sample's direction.
 */
export function drawCharacter(plot: Plot, spec: CharacterSpec): void {
  const guest = spec.kind === 'guest';
  const seated = guest && spec.pose === 'sitting';
  const c = colorsFor(spec);
  const outline = P.outline;
  const x = ANCHOR_X;
  const y = BASELINE_Y;
  const bodyHeight = seated ? P.body.seated : P.body.standing;
  const bh = bodyHeight;
  const shoulderY = y - bodyHeight;
  const bodyWidth = guest ? P.body.guestWidth : P.body.staffWidth;
  const half = Math.floor(bodyWidth / 2);
  const shape = (points: readonly Point[], fill: string) =>
    polygon(plot, points.map(([dx, dy]) => [x + dx, shoulderY + dy] as const), fill);
  const detail = (dx: number, dy: number, w: number, h: number, fill: string) =>
    plot(x + dx, shoulderY + dy, w, h, fill);

  // Cleaner's mop handle is carried at an angle behind the near arm.
  const mopTop: Point = [half + 9, -16];
  const mopBottom: Point = [half + 2, bh - 1];
  const mopXAt = (dy: number) => mopTop[0] + (mopBottom[0] - mopTop[0]) * (dy - mopTop[1]) / (mopBottom[1] - mopTop[1]);
  if (spec.kind === 'cleaner') {
    const [tx, ty] = mopTop;
    const [bx, by] = mopBottom;
    shape([[tx - 1, ty - 1], [tx + 2, ty - 1], [bx + 2, by], [bx - 1, by]], outline);
    shape([[tx, ty], [tx + 1, ty], [bx + 1, by], [bx, by]], SEA_GLASS.wood[1]);
  }

  // Legs.
  if (seated) {
    // Bent knee over the front of the chair, with the second shoe tucked back.
    shape([[-half, 7], [half - 1, 7], [half, bh - 4], [0, bh - 3], [-4, bh], [-11, bh], [-13, bh - 2], [-13, bh - 5], [-9, bh - 7]], outline);
    shape([[-half, 8], [half - 2, 8], [half - 1, bh - 5], [0, bh - 4], [-5, bh - 5], [-11, bh - 4], [-11, bh - 5], [-8, bh - 7]], c.trousers);
    detail(-12, bh - 3, 5, 1, c.shoe);
    detail(1, bh - 4, 3, 1, c.shoe);
  } else {
    shape([[-half + 2, 7], [half - 1, 7], [half, bh - 1], [half + 1, bh], [half + 1, bh + 2], [0, bh + 2], [-1, bh - 4], [-2, bh + 1], [-half - 3, bh + 1], [-half - 3, bh - 1], [-half - 1, bh - 2]], outline);
    shape([[-half + 1, 8], [half - 2, 8], [half - 1, bh - 2], [1, bh - 2], [0, bh - 5], [-2, bh - 5], [-3, bh - 2], [-half, bh - 2]], c.trousers);
    detail(-half - 2, bh - 1, 5, 1, c.shoe);
    detail(1, bh, half - 1, 1, c.shoe);
  }

  // Torso.
  shape([[-half + 2, -2], [half - 2, -2], [half + 1, 1], [half + 1, 8], [half - 1, 10], [-half, 10], [-half - 2, 8], [-half - 2, 1]], outline);
  shape([[-half + 2, -1], [half - 2, -1], [half, 1], [half, 7], [half - 1, 9], [-half, 9], [-half - 1, 7], [-half - 1, 2]], c.shirt);
  shape([[half - 2, 1], [half, 2], [half, 7], [half - 1, 9], [half - 4, 9], [half - 3, 7]], c.shirtShade);

  const hangingArm = (sleeve: string, sleeveShade: string, hand: string) => {
    shape([[-half - 1, 2], [-half + 2, 3], [-half + 2, 9], [-half, 12], [-half - 4, 12], [-half - 4, 4]], outline);
    shape([[-half - 1, 3], [-half + 1, 4], [-half + 1, 8], [-half - 3, 9], [-half - 3, 4]], sleeve);
    detail(-half + 0, 4, 1, 5, sleeveShade);
    detail(-half - 3, 9, 3, 2, hand);
  };

  if (guest) {
    if (seated) {
      // Forearm resting forward on the table edge.
      shape([[-half - 1, 2], [-half + 2, 3], [-half + 1, 6], [-half - 3, 8], [-half - 7, 8], [-half - 8, 6], [-half - 6, 4], [-half - 4, 4]], outline);
      shape([[-half - 1, 3], [-half, 4], [-half - 1, 6], [-half - 4, 7], [-half - 5, 5]], c.shirtShade);
      detail(-half - 7, 5, 3, 2, c.skin);
    } else {
      hangingArm(c.shirt, c.shirtShade, c.skin);
    }
    // Cozy sweater: collar plus two knit trim stripes.
    detail(-half + 3, 3, 4, 1, c.trim);
    detail(-half + 2, 8, half, 1, c.shirtShade);
    detail(-half + 2, 6, 6, 1, c.trim);
    detail(-half + 3, 8, 6, 1, c.trim);
  } else if (spec.kind === 'waiter') {
    // Dark vest with cream V-collar, coral bow tie and highlight buttons.
    shape([[-half + 2, -1], [-half + 5, 2], [-1, 0], [half - 4, -1], [half - 2, 2], [half - 2, 8], [0, 10], [-2, 9], [-5, 10], [-half + 1, 8], [-half + 1, 1]], c.vest);
    shape([[-half + 2, 0], [2, 0], [1, 2], [-3, 6], [-6, 3]], SEA_GLASS.cream);
    shape([[-7, 2], [-4, 3], [0, 2], [0, 5], [-4, 4], [-7, 5]], c.trim);
    detail(half - 2, 3, 2, 4, c.shirt);
    detail(-3, 6, 1, 1, SEA_GLASS.highlight);
    detail(-3, 8, 1, 1, SEA_GLASS.highlight);
    // Outstretched serving arm.
    shape([[-half - 1, 3], [-half + 2, 4], [-half + 1, 7], [-half - 4, 8], [-half - 8, 6], [-half - 8, 3], [-half - 5, 2]], outline);
    shape([[-half - 2, 4], [-half, 5], [-half - 2, 7], [-half - 4, 7], [-half - 7, 5], [-half - 7, 4]], c.shirt);
    detail(-half - 7, 4, 3, 2, c.skin);
  } else if (spec.kind === 'chef') {
    // Double-breasted jacket: overlap seam and two rows of dark buttons.
    shape([[-1, 0], [half - 3, 0], [half - 2, 9], [1, 9]], SEA_GLASS.fleck);
    detail(-1, 1, 1, 8, c.shirtShade);
    for (const row of [3, 5, 7]) {
      detail(-4, row, 1, 1, outline);
      detail(2, row, 1, 1, outline);
    }
    // Coral neckerchief.
    shape([[-6, -1], [2, -1], [1, 1], [-2, 3], [-4, 3], [-6, 1]], c.trim);
    detail(-3, 3, 1, 1, '#a9524f');
    hangingArm(c.shirt, c.shirtShade, c.skin);
  } else {
    // Cleaner: teal overall bib with straps and pocket.
    detail(-half + 2, -1, 2, 5, c.vest);
    detail(half - 4, -1, 2, 5, c.vest);
    shape([[-half + 1, 4], [half - 2, 4], [half - 1, 10], [-half, 10]], c.vest);
    detail(-4, 5, 6, 2, c.trim);
    detail(-half + 2, 4, 1, 1, GLOVE);
    detail(half - 4, 4, 1, 1, GLOVE);
    hangingArm(c.shirt, c.shirtShade, GLOVE);
    detail(-half - 3, 10, 3, 1, GLOVE_SHADE);
  }

  if (spec.kind === 'chef') {
    // Dark apron tied at the waist, falling over the trousers.
    shape([[-half, 6], [half - 1, 6], [half, bh - 3], [-half - 1, bh - 3]], outline);
    shape([[-half + 1, 7], [half - 2, 7], [half - 1, bh - 4], [-half, bh - 4]], c.vest);
    detail(-half + 1, 7, bodyWidth - 3, 1, SEA_GLASS.metal[2]);
    detail(half - 3, 8, 1, bh - 13, '#1d303c');
  }

  if (spec.kind === 'cleaner') {
    // Gloved near hand gripping the angled mop, and the mop head at the floor.
    const gripY = 6;
    detail(Math.round(mopXAt(gripY)) - 1, gripY, 3, 3, outline);
    detail(Math.round(mopXAt(gripY)), gripY + 1, 2, 1, GLOVE);
    const [bx, by] = mopBottom;
    shape([[bx - 5, by - 1], [bx + 4, by - 1], [bx + 6, by + 3], [bx - 6, by + 3]], outline);
    shape([[bx - 4, by], [bx + 3, by], [bx + 5, by + 2], [bx - 5, by + 2]], SEA_GLASS.floor[0]);
    for (let i = -4; i <= 4; i += 2) detail(bx + i, by + 1, 1, 1, SEA_GLASS.seam);
  }

  // Contoured 3/4 head with an independently drawn hairline.
  const headTop = shoulderY - P.headHeight + 2;
  const headLeft = x - Math.floor(P.headWidth / 2) - 1;
  const headPoint = ([dx, dy]: Point): Point => [
    headLeft + Math.round(dx * P.headWidth / 24),
    headTop + Math.round(dy * P.headHeight / 22),
  ];
  const tuft = (points: readonly Point[], fill: string) => polygon(plot, points.map(headPoint), fill);
  const pixel = (dx: number, dy: number, w: number, h: number, fill: string) => {
    const [px, py] = headPoint([dx, dy]);
    plot(px, py, w, h, fill);
  };

  if (spec.kind === 'chef') {
    // Tall puffy toque sits behind the hairline.
    tuft([[3, 7], [1, 2], [2, -3], [5, -6], [9, -6], [12, -8], [16, -7], [19, -4], [22, -1], [22, 7]], outline);
    tuft([[4, 6], [2, 2], [3, -2], [6, -5], [9, -5], [12, -7], [16, -6], [18, -3], [21, -1], [21, 6]], SEA_GLASS.fleck);
    tuft([[14, -5], [17, -4], [20, -1], [21, 5], [17, 5], [17, -1]], c.shirtShade);
    pixel(6, -3, 4, 1, '#ffffff');
  }

  tuft(P.head.outer, outline);
  tuft(P.head.hair, c.hair);
  tuft(P.head.glint, c.hairLight);
  tuft(P.head.face, c.skin);
  tuft([[3, 15], [6, 18], [13, 19], [17, 17], [20, 13], [21, 13], [20, 17], [18, 20], [12, 21], [7, 21], [4, 19]], c.skinShade);
  tuft([[17, 13], [20, 12], [21, 14], [20, 17], [17, 17]], c.skin);
  pixel(19, 14, 1, 1, c.skinShade);
  pixel(5, 12, 2, 1, c.eye);
  pixel(5, 13, 1, 2, c.eye);
  pixel(11, 12, 2, 1, c.eye);
  pixel(11, 13, 2, 2, c.eye);
  pixel(11, 13, 1, 1, SEA_GLASS.cream);
  pixel(4, 15, 2, 1, c.blush);
  pixel(13, 15, 3, 1, c.blush);
  pixel(7, 15, 1, 1, c.skinShade);
  pixel(8, 17, 3, 1, c.smile);
  pixel(9, 18, 1, 1, c.smile);

  if (guest) {
    // Side hair lock with a clip accessory.
    tuft(P.head.lock, c.hair);
    pixel(17, 10, 2, 2, c.accessory);
    pixel(18, 10, 1, 1, SEA_GLASS.cream);
  } else if (spec.kind === 'waiter') {
    tuft([[3, 5], [5, 3], [17, 3], [21, 5], [21, 7], [4, 7]], c.vest);
    tuft([[4, 4], [6, 2], [16, 2], [20, 4], [20, 5], [4, 5]], c.shirtShade);
    pixel(5, 5, 14, 1, SEA_GLASS.cream);
    pixel(3, 7, 11, 1, c.vest);
  } else if (spec.kind === 'chef') {
    // Toque band across the brow.
    tuft([[2, 4], [22, 4], [22, 7], [2, 8]], outline);
    tuft([[3, 5], [21, 5], [21, 6], [3, 7]], SEA_GLASS.cream);
    pixel(4, 6, 16, 1, c.shirtShade);
  } else {
    // Visor cap with the brim reaching forward.
    tuft([[3, 6], [4, 2], [8, 0], [16, 0], [20, 2], [22, 6], [22, 8], [3, 8]], outline);
    tuft([[4, 6], [5, 3], [9, 1], [15, 1], [19, 3], [21, 6], [21, 7], [4, 7]], c.vest);
    pixel(7, 2, 8, 1, c.trim);
    tuft([[-3, 7], [4, 6], [13, 7], [13, 9], [-2, 9]], outline);
    tuft([[-2, 8], [4, 7], [12, 8], [-1, 8.6]], SEA_GLASS.metal[2]);
  }

  if (spec.kind === 'waiter') {
    // Serving tray with a cloche plate and a cup.
    const trayX = x - half - 13;
    plot(trayX - 1, shoulderY + 1, 16, 2, outline);
    plot(trayX + 1, shoulderY + 1, 12, 1, SEA_GLASS.metal[0]);
    plot(trayX + 2, shoulderY - 1, 7, 2, SEA_GLASS.frame);
    plot(trayX + 3, shoulderY - 2, 5, 2, SEA_GLASS.cream);
    plot(trayX + 4, shoulderY - 3, 3, 1, SEA_GLASS.fabric[1]);
    plot(trayX + 10, shoulderY - 4, 3, 5, SEA_GLASS.wall[2]);
    plot(trayX + 10, shoulderY - 4, 2, 3, SEA_GLASS.cream);
  }
}

/** Wraps a plotter so geometry is mirrored across a canvas of the given width. */
export function mirrored(plot: Plot, width: number, facing: 1 | -1): Plot {
  if (facing === 1) return plot;
  return (x, y, w, h, color) => plot(width - x - w, y, w, h, color);
}

function pixelCanvas(width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; plot: Plot } {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not draw pixel texture');
  ctx.imageSmoothingEnabled = false;
  const plot: Plot = (x, y, w, h, color) => {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), w, h);
  };
  return { canvas, ctx, plot };
}

function crispTexture(canvas: HTMLCanvasElement): CanvasTexture {
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = texture.magFilter = NearestFilter;
  return texture;
}

function characterTexture(spec: CharacterSpec): CanvasTexture {
  const { canvas, plot } = pixelCanvas(CHARACTER_WIDTH, CHARACTER_HEIGHT);
  drawCharacter(mirrored(plot, CHARACTER_WIDTH, spec.facing), spec);
  return crispTexture(canvas);
}

// ---------------------------------------------------------------------------
// Patience meter — P's framed speech bubble with hourglass and fill bar.
// ---------------------------------------------------------------------------

export const METER_WIDTH = 36;
export const METER_HEIGHT = 12;
const METER_TRACK = 22;
const METER_PIXEL = 0.0235;

function mixHex(fromHex: string, toHex: string, t: number): string {
  const a = Number.parseInt(fromHex.slice(1), 16);
  const b = Number.parseInt(toHex.slice(1), 16);
  const ch = (shift: number) => Math.round(((a >> shift) & 255) + (((b >> shift) & 255) - ((a >> shift) & 255)) * t);
  return `#${((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, '0')}`;
}

/** Fill width in pixels and fill/highlight colors for a patience level. */
export function meterFill(patience: number): { width: number; fill: string; highlight: string } {
  const p = Math.max(0, Math.min(1, patience));
  const width = p <= 0 ? 0 : Math.max(1, Math.round(METER_TRACK * p));
  if (p >= 0.6) return { width, fill: '#e6a954', highlight: '#ffd483' };
  const fill = patienceColor(p);
  return { width, fill, highlight: mixHex(fill, '#fff3d6', 0.45) };
}

export function drawPatienceMeter(plot: Plot, patience: number): void {
  const { width, fill, highlight } = meterFill(patience);
  const frame = '#344449';
  const cream = '#fcf2d7';
  plot(1, 0, 34, 10, frame);
  plot(0, 1, 36, 8, frame);
  plot(1, 1, 34, 8, cream);
  plot(2, 2, 32, 6, frame);
  sprite(plot, 4, 2, ['HHH', 'H.H', '.H.', 'H.H', 'HHH'], { H: cream });
  plot(10, 3, METER_TRACK, 4, '#697679');
  if (width > 0) {
    plot(10, 3, width, 4, fill);
    plot(10, 3, width, 1, highlight);
  }
  // Pointer tail toward the guest.
  plot(17, 10, 3, 1, frame);
  plot(18, 11, 1, 1, frame);
}

interface PatienceMeterSlot {
  mesh: Mesh;
  material: MeshBasicMaterial;
  texture: CanvasTexture;
  ctx: CanvasRenderingContext2D;
  plot: Plot;
  key: string;
}

export class Billboards {
  readonly root = new Group();
  private readonly guests = new GuestMotionTracker();
  private readonly staffFacing = new Map<EntityId, 1 | -1>();
  private readonly people: Sprite[] = [];
  private readonly shadows: Mesh[] = [];
  private readonly bars: PatienceMeterSlot[] = [];
  private readonly costumes = new Map<string, SpriteMaterial>();
  private readonly quad = new PlaneGeometry(1, 1);
  private readonly shadowTex = createContactShadowTexture();
  private readonly shadowMat = new MeshBasicMaterial({
    map: this.shadowTex,
    transparent: true,
    depthWrite: false,
  });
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
        // Same pixel density standing or seated; the seated pose is simply shorter.
        this.person(
          { kind: 'guest', variant: g.variant, pose: g.seated ? 'sitting' : 'standing', facing: g.facing },
          g.x,
          g.y,
          g.z,
          1.16,
        );
      }

      // Camera-facing pixel meters transitioning amber → orange → red.
      for (const party of Object.values(snapshot.service.parties)) {
        const patience = 1 - (snapshot.tick + clampedAlpha - party.arrivedTick) / (BALANCE.patienceSeconds * snapshot.tickHz);
        if (party.servedTick === null && party.status !== 'eating' && patience > 0) {
          const visual = partyCenter.get(party.id);
          const lead = party.guestTiles?.[0];
          if (!visual && !lead) continue;
          const bx = visual ? visual.x / visual.count : lead!.x + 0.5;
          const bz = visual ? visual.z / visual.count : lead!.y + 0.5;
          this.bar(camera, bx, 1.42, bz, patience);
        }
      }
    }

    for (let i = this.personCount; i < this.people.length; i++) this.people[i]!.visible = false;
    for (let i = this.shadowCount; i < this.shadows.length; i++) this.shadows[i]!.visible = false;
    for (let i = this.barCount; i < this.bars.length; i++) this.bars[i]!.mesh.visible = false;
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
    for (const bar of this.bars) {
      bar.texture.dispose();
      bar.material.dispose();
    }
    this.bars.length = 0;
    this.people.length = 0;
    this.shadows.length = 0;
    this.quad.dispose();
    this.shadowMat.dispose();
    this.shadowTex.dispose();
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
    let person = this.people[index];
    if (!person) {
      person = new Sprite(material);
      person.center.set(0.5, 0);
      this.people.push(person);
      this.root.add(person);
    }
    person.material = material;
    person.visible = true;
    person.position.set(x, y, z);
    person.scale.set(height * CHARACTER_WIDTH / CHARACTER_HEIGHT, height, 1);
  }

  private bar(camera: OrthographicCamera, x: number, y: number, z: number, patience: number): void {
    const index = this.barCount++;
    let bar = this.bars[index];
    if (!bar) {
      const { canvas, ctx, plot } = pixelCanvas(METER_WIDTH, METER_HEIGHT);
      const texture = crispTexture(canvas);
      const material = new MeshBasicMaterial({ map: texture, alphaTest: 0.5, transparent: false });
      const mesh = new Mesh(this.quad, material);
      mesh.scale.set(METER_WIDTH * METER_PIXEL, METER_HEIGHT * METER_PIXEL, 1);
      mesh.renderOrder = 8;
      this.root.add(mesh);
      bar = { mesh, material, texture, ctx, plot, key: '' };
      this.bars.push(bar);
    }
    // Redraw only when the visible pixel fill or its color actually changes.
    const { width, fill } = meterFill(patience);
    const key = `${width}:${fill}`;
    if (key !== bar.key) {
      bar.ctx.clearRect(0, 0, METER_WIDTH, METER_HEIGHT);
      drawPatienceMeter(bar.plot, patience);
      bar.texture.needsUpdate = true;
      bar.key = key;
    }
    bar.mesh.visible = true;
    bar.mesh.position.set(x, y, z);
    bar.mesh.quaternion.copy(camera.quaternion);
  }
}
