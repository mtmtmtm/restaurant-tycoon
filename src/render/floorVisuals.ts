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

// Picture P · Service Uniform cohesive pixel-art accents
const INK = '#38323b';
const LINE = SEA_GLASS.line; // #3d5555
const CREAM = SEA_GLASS.cream; // #fff7de
const CORAL = SEA_GLASS.fabric[1]; // #b77268
const CORAL_LIGHT = SEA_GLASS.fabric[0]; // #ebac9d
const LEAF = SEA_GLASS.leaf[0]; // #5f9174
const LEAF_LIGHT = SEA_GLASS.leaf[1]; // #9dba82
const AMBER = '#e6a954';
const AMBER_LIGHT = '#ffd483';
const METER_DARK = '#344449';
const METER_TRACK = '#697679';
const CRIMSON = SEA_GLASS.guest; // #a34753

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
  rim: Mesh;
  plate: Mesh;
  food: Mesh;
  garnish: Mesh;
  highlight: Mesh;
  smudge: Mesh;
}

interface PopupCacheEntry {
  texture: CanvasTexture;
  aspect: number;
}

function makePixelTexture(canvas: HTMLCanvasElement): CanvasTexture {
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = NearestFilter;
  texture.magFilter = NearestFilter;
  texture.needsUpdate = true;
  return texture;
}

function makeCanvas(width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not create 2D canvas context');
  ctx.imageSmoothingEnabled = false;
  return { canvas, ctx };
}

function plot(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string): void {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), w, h);
}

function drawPattern(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  rows: readonly string[],
  colors: Readonly<Record<string, string>>,
): void {
  for (let y = 0; y < rows.length; y++) {
    const row = rows[y]!;
    for (let x = 0; x < row.length; x++) {
      const ch = row[x]!;
      const fill = colors[ch];
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fillRect(ox + x, oy + y, 1, 1);
      }
    }
  }
}

// --- Pixel-art plate top textures (16x16 NearestFilter) ---------------------

function createPlateTexture(dirty: boolean): CanvasTexture {
  const { canvas, ctx } = makeCanvas(16, 16);
  const base = dirty ? '#e2d7c2' : CREAM;
  const rim = dirty ? SEA_GLASS.seam : SEA_GLASS.metal[0];
  plot(ctx, 0, 0, 16, 16, base);
  // Subtle pixel rim ring
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const dx = x - 7.5;
      const dy = y - 7.5;
      const d = Math.hypot(dx, dy);
      if (d >= 6.4) {
        plot(ctx, x, y, 1, 1, LINE);
      } else if (d >= 4.7 && d < 5.6) {
        plot(ctx, x, y, 1, 1, rim);
      }
    }
  }
  if (dirty) {
    // Pixelated crumbs and sauce smudge
    plot(ctx, 5, 6, 3, 2, '#7d5c4c');
    plot(ctx, 8, 8, 2, 2, CORAL);
    plot(ctx, 6, 9, 1, 1, INK);
    plot(ctx, 10, 6, 1, 1, '#7d5c4c');
  } else {
    // Subtle warm specular pixel
    plot(ctx, 4, 4, 2, 1, '#ffffff');
  }
  return makePixelTexture(canvas);
}

// --- Pixel-art status badges (20x20 NearestFilter) --------------------------

function createBadgeTexture(kind: 'worn' | 'broken' | 'dirty'): CanvasTexture {
  const { canvas, ctx } = makeCanvas(20, 20);
  const bg = kind === 'broken' ? CRIMSON : kind === 'worn' ? AMBER : SEA_GLASS.wood[1];
  const topHi = kind === 'broken' ? CORAL : kind === 'worn' ? AMBER_LIGHT : SEA_GLASS.wood[0];

  // Crisp pixel-art circular medallion with #38323b outer ink + #3d5555 inner rim
  for (let y = 0; y < 20; y++) {
    for (let x = 0; x < 20; x++) {
      const d = Math.hypot(x - 9.5, y - 9.5);
      if (d <= 8.6) {
        if (d > 7.4) plot(ctx, x, y, 1, 1, INK);
        else if (d > 6.5) plot(ctx, x, y, 1, 1, LINE);
        else plot(ctx, x, y, 1, 1, y < 7 ? topHi : bg);
      }
    }
  }

  if (kind === 'broken') {
    drawPattern(ctx, 8, 4, [
      'OO.',
      'CCO',
      'CCO',
      'CCO',
      'CCO',
      'CCO',
      'CCO',
      '.OO',
      '...',
      'CCO',
      'CCO',
      '.OO',
    ], { C: CREAM, O: INK });
  } else if (kind === 'worn') {
    drawPattern(ctx, 5, 5, [
      '.....OO..',
      '....OCCO.',
      '...OCC.CO',
      '...OCCCO.',
      '....CCOO.',
      '...OCCO..',
      '..OCCO...',
      '.OCCO....',
      '.OCO.....',
      '..O......',
    ], { C: CREAM, O: INK });
  } else {
    // Dirty table icon: pixel plate + rising dark/cream stink wisps
    drawPattern(ctx, 4, 4, [
      '..C..C..C...',
      '.C..C..C....',
      '..C..C..C...',
      '............',
      '............',
      '..OOOOOOOO..',
      '.OCCCCCCCCO.',
      'OCCSSCCSSCCO',
      '.OCCCCCCCCO.',
      '..OOOOOOOO..',
    ], { C: CREAM, O: INK, S: '#7d5c4c' });
  }
  return makePixelTexture(canvas);
}

// --- Pixel-art work progress ring (24x24 NearestFilter) ---------------------

function drawProgressRing(ctx: CanvasRenderingContext2D, item: WorkIndicator): void {
  const size = 24;
  const cx = 11.5;
  const cy = 11.5;
  ctx.clearRect(0, 0, size, size);

  const accent = item.category === 'kitchen'
    ? AMBER
    : item.category === 'cleaning'
      ? LEAF
      : CORAL;
  const accentHi = item.category === 'kitchen'
    ? AMBER_LIGHT
    : item.category === 'cleaning'
      ? LEAF_LIGHT
      : CORAL_LIGHT;

  const progress = Math.max(0.03, Math.min(1, item.progress));

  // Pixel-plotted concentric medallion + clockwise progress arc
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const d = Math.hypot(dx, dy);
      if (d > 10.7) continue;

      if (d > 9.5) {
        plot(ctx, x, y, 1, 1, INK);
      } else if (d > 8.6) {
        plot(ctx, x, y, 1, 1, METER_DARK);
      } else if (d >= 5.7) {
        // Progress ring band: angle clockwise from 12 o'clock (-PI/2)
        let angle = Math.atan2(dy, dx) + Math.PI / 2;
        if (angle < 0) angle += Math.PI * 2;
        const frac = angle / (Math.PI * 2);
        if (frac <= progress) {
          plot(ctx, x, y, 1, 1, y < 11 ? accentHi : accent);
        } else {
          plot(ctx, x, y, 1, 1, METER_TRACK);
        }
      } else if (d >= 4.9) {
        plot(ctx, x, y, 1, 1, METER_DARK);
      } else {
        plot(ctx, x, y, 1, 1, CREAM);
      }
    }
  }

  // Crisp 1px-grid center icon matching job kind
  if (item.kind === 'cook_order') {
    drawPattern(ctx, 9, 8, [
      '...R...',
      '..RAR..',
      '.RAAAR.',
      '.RACAR.',
      '.RAAAR.',
      '..RRR..',
    ], { R: CORAL, A: AMBER, C: CREAM });
  } else if (item.kind === 'prep_order') {
    drawPattern(ctx, 8, 9, [
      '.MMMMMOO',
      'MMMMMOWO',
      '.OOOO.OO',
      '...LL...',
      '..LLLL..',
    ], { M: SEA_GLASS.metal[0], O: INK, W: SEA_GLASS.wood[1], L: LEAF });
  } else if (item.kind === 'wash_dishes' || item.kind === 'clear_table') {
    drawPattern(ctx, 8, 8, [
      '....TT..',
      '...TSST.',
      '....TT..',
      '.TT.....',
      'TSST.TT.',
      '.TT..TT.',
    ], { T: LINE, S: SEA_GLASS.sky });
  } else {
    // Service plate / cloche
    drawPattern(ctx, 8, 9, [
      '...OO...',
      '..OCCO..',
      '.OCCCCO.',
      'OOOOOOOO',
      '.RRRRRR.',
    ], { O: INK, C: CREAM, R: CORAL });
  }
}

// --- Pixel-art steam & sparkle accents (12x12 NearestFilter) ----------------

const STEAM_FRAMES: readonly (readonly string[])[] = [
  [
    '............',
    '....m.......',
    '...mCm......',
    '....mCm.....',
    '.....m......',
    '....m.......',
    '...mCm......',
    '....m.......',
    '.....m......',
    '....mCm.....',
    '.....m......',
    '............',
  ],
  [
    '.....m......',
    '....mCm.....',
    '.....m......',
    '....m.......',
    '...mCm......',
    '....mCm.....',
    '.....m......',
    '....m.......',
    '...mCm......',
    '....m.......',
    '............',
    '............',
  ],
  [
    '....m.......',
    '...mCm......',
    '....mCm.....',
    '.....m......',
    '....m.......',
    '...mCm......',
    '....m.......',
    '.....m......',
    '....mCm.....',
    '.....m......',
    '....m.......',
    '............',
  ],
];

const SPARKLE_FRAMES: readonly (readonly string[])[] = [
  [
    '.....L......',
    '....LCL.....',
    '.....L......',
    '..L..C..L...',
    '.LCLCCCLCL..',
    '..L..C..L...',
    '.....L......',
    '....LCL.....',
    '.....L....A.',
    '.........ACA',
    '..........A.',
    '............',
  ],
  [
    '............',
    '.....A......',
    '....ACA.....',
    '.....A......',
    '....LCL.....',
    '..LLCCCLL...',
    '....LCL.....',
    '.....L......',
    '..S.........',
    '.SCS........',
    '..S.........',
    '............',
  ],
  [
    '........L...',
    '.......LCL..',
    '........L...',
    '............',
    '....S.......',
    '...SCS......',
    '..SCCCS.....',
    '...SCS......',
    '....S.......',
    '.......A....',
    '......ACA...',
    '.......A....',
  ],
];

function createAccentFrames(
  frames: readonly (readonly string[])[],
  colors: Readonly<Record<string, string>>,
): { textures: CanvasTexture[]; materials: SpriteMaterial[] } {
  const textures: CanvasTexture[] = [];
  const materials: SpriteMaterial[] = [];
  for (const frame of frames) {
    const { canvas, ctx } = makeCanvas(12, 12);
    drawPattern(ctx, 0, 0, frame, colors);
    const tex = makePixelTexture(canvas);
    const mat = new SpriteMaterial({ map: tex, transparent: true, opacity: 0.88, depthTest: false });
    textures.push(tex);
    materials.push(mat);
  }
  return { textures, materials };
}

// --- Crisp 4x5 pixel bitmap font for floating +$12 / reputation popups ------

const PIXEL_FONT: Readonly<Record<string, readonly string[]>> = {
  '0': ['111', '1.1', '1.1', '1.1', '111'],
  '1': ['.1.', '11.', '.1.', '.1.', '111'],
  '2': ['111', '..1', '111', '1..', '111'],
  '3': ['111', '..1', '111', '..1', '111'],
  '4': ['1.1', '1.1', '111', '..1', '..1'],
  '5': ['111', '1..', '111', '..1', '111'],
  '6': ['111', '1..', '111', '1.1', '111'],
  '7': ['111', '..1', '..1', '.1.', '.1.'],
  '8': ['111', '1.1', '111', '1.1', '111'],
  '9': ['111', '1.1', '111', '..1', '111'],
  '+': ['...', '.1.', '111', '.1.', '...'],
  '-': ['...', '...', '111', '...', '...'],
  '$': ['.1.', '111', '11.', '.11', '111'],
  '★': ['..1..', '.111.', '11111', '.111.', '1...1'],
  ' ': ['..', '..', '..', '..', '..'],
  '!': ['1', '1', '1', '.', '1'],
};

function createPopupTexture(text: string, tone: PopupTone): PopupCacheEntry {
  const glyphs = [...text].map((ch) => PIXEL_FONT[ch] ?? PIXEL_FONT['!']!);
  const textWidth = glyphs.reduce((sum, g, idx) => sum + g[0]!.length + (idx > 0 ? 1 : 0), 0);
  const width = Math.max(30, textWidth + 10);
  const height = 13;
  const { canvas, ctx } = makeCanvas(width, height);

  const fill = tone === 'cash' ? LEAF : tone === 'rep_up' ? AMBER : CRIMSON;
  const topHi = tone === 'cash' ? LEAF_LIGHT : tone === 'rep_up' ? AMBER_LIGHT : CORAL;

  // Picture P stepped pixel pill (outer #38323b border, #fff7de corner ticks, 1px top highlight)
  plot(ctx, 2, 0, width - 4, 1, INK);
  plot(ctx, 2, height - 1, width - 4, 1, INK);
  plot(ctx, 1, 1, width - 2, height - 2, INK);
  plot(ctx, 0, 2, width, height - 4, INK);

  // Cream inner trim
  plot(ctx, 2, 1, width - 4, height - 2, CREAM);
  plot(ctx, 1, 2, width - 2, height - 4, CREAM);

  // Colored pill body
  plot(ctx, 2, 2, width - 4, height - 4, fill);
  plot(ctx, 2, 2, width - 4, 1, topHi);

  // Draw crisp pixel glyphs with 1px dark drop shadow
  let cursorX = Math.floor((width - textWidth) / 2);
  const startY = 4;
  for (const glyph of glyphs) {
    for (let gy = 0; gy < glyph.length; gy++) {
      const row = glyph[gy]!;
      for (let gx = 0; gx < row.length; gx++) {
        if (row[gx] === '1') {
          plot(ctx, cursorX + gx, startY + gy + 1, 1, 1, INK);
        }
      }
    }
    for (let gy = 0; gy < glyph.length; gy++) {
      const row = glyph[gy]!;
      for (let gx = 0; gx < row.length; gx++) {
        if (row[gx] === '1') {
          plot(ctx, cursorX + gx, startY + gy, 1, 1, CREAM);
        }
      }
    }
    cursorX += glyph[0]!.length + 1;
  }

  return { texture: makePixelTexture(canvas), aspect: width / height };
}

// --- Pixel-art tile selection rings, hover borders, and build ghosts --------

function createTileOverlayTexture(
  kind: 'hover' | 'select' | 'move' | 'remove' | 'ghost_valid' | 'ghost_invalid',
): CanvasTexture {
  const { canvas, ctx } = makeCanvas(16, 16);

  if (kind === 'hover') {
    // Crisp corner brackets in #3d5555 + #fff7de inner accent
    for (const [cx, cy] of [[0, 0], [12, 0], [0, 12], [12, 12]] as const) {
      plot(ctx, cx, cy, 4, 4, 'rgba(61, 85, 85, 0.72)');
    }
    plot(ctx, 1, 1, 14, 14, 'rgba(255, 247, 222, 0.20)');
    // Hollow out center corners so brackets read crisply
    plot(ctx, 2, 2, 12, 12, 'rgba(255, 247, 222, 0.14)');
    for (const [bx, by, bw, bh] of [
      [1, 1, 3, 1], [1, 1, 1, 3],
      [12, 1, 3, 1], [14, 1, 1, 3],
      [1, 14, 3, 1], [1, 12, 1, 3],
      [12, 14, 3, 1], [14, 12, 1, 3],
    ] as const) {
      plot(ctx, bx, by, bw, bh, CREAM);
    }
    return makePixelTexture(canvas);
  }

  if (kind === 'select') {
    // Crisp pixel-art selection ring: #3d5555 outline + #fff7de cream corners + #5f9174 sea-glass frame
    plot(ctx, 0, 0, 16, 1, LINE);
    plot(ctx, 0, 15, 16, 1, LINE);
    plot(ctx, 0, 0, 1, 16, LINE);
    plot(ctx, 15, 0, 1, 16, LINE);
    plot(ctx, 1, 1, 14, 1, LEAF);
    plot(ctx, 1, 14, 14, 1, LEAF);
    plot(ctx, 1, 1, 1, 14, LEAF);
    plot(ctx, 14, 1, 1, 14, LEAF);
    // Bright cream corner ticks
    for (const [x, y] of [[1, 1], [2, 1], [1, 2], [14, 1], [13, 1], [14, 2], [1, 14], [2, 14], [1, 13], [14, 14], [13, 14], [14, 13]] as const) {
      plot(ctx, x, y, 1, 1, CREAM);
    }
    plot(ctx, 2, 2, 12, 12, 'rgba(95, 145, 116, 0.22)');
    return makePixelTexture(canvas);
  }

  if (kind === 'move') {
    plot(ctx, 0, 0, 16, 1, INK);
    plot(ctx, 0, 15, 16, 1, INK);
    plot(ctx, 0, 0, 1, 16, INK);
    plot(ctx, 15, 0, 1, 16, INK);
    plot(ctx, 1, 1, 14, 1, AMBER);
    plot(ctx, 1, 14, 14, 1, AMBER);
    plot(ctx, 1, 1, 1, 14, AMBER);
    plot(ctx, 14, 1, 1, 14, AMBER);
    plot(ctx, 2, 2, 12, 12, 'rgba(230, 169, 84, 0.26)');
    return makePixelTexture(canvas);
  }

  if (kind === 'remove') {
    plot(ctx, 0, 0, 16, 1, INK);
    plot(ctx, 0, 15, 16, 1, INK);
    plot(ctx, 0, 0, 1, 16, INK);
    plot(ctx, 15, 0, 1, 16, INK);
    plot(ctx, 1, 1, 14, 1, CORAL);
    plot(ctx, 1, 14, 14, 1, CORAL);
    plot(ctx, 1, 1, 1, 14, CORAL);
    plot(ctx, 14, 1, 1, 14, CORAL);
    plot(ctx, 2, 2, 12, 12, 'rgba(163, 71, 83, 0.30)');
    // Subtle corner pixel X ticks
    for (let i = 3; i < 6; i++) {
      plot(ctx, i, i, 1, 1, CREAM);
      plot(ctx, 15 - i, i, 1, 1, CREAM);
      plot(ctx, i, 15 - i, 1, 1, CREAM);
      plot(ctx, 15 - i, 15 - i, 1, 1, CREAM);
    }
    return makePixelTexture(canvas);
  }

  // Placement ghost footprint tile (valid / invalid) with crisp outline + pixel checkerboard dither
  const border = kind === 'ghost_valid' ? LINE : INK;
  const accent = kind === 'ghost_valid' ? LEAF : CRIMSON;
  const tint = kind === 'ghost_valid' ? 'rgba(95, 145, 116, 0.42)' : 'rgba(183, 114, 104, 0.48)';
  plot(ctx, 0, 0, 16, 1, border);
  plot(ctx, 0, 15, 16, 1, border);
  plot(ctx, 0, 0, 1, 16, border);
  plot(ctx, 15, 0, 1, 16, border);
  for (let y = 1; y < 15; y++) {
    for (let x = 1; x < 15; x++) {
      if ((x + y) % 2 === 0) {
        plot(ctx, x, y, 1, 1, tint);
      }
    }
  }
  // Crisp inner corner pixels
  plot(ctx, 1, 1, 2, 1, accent);
  plot(ctx, 1, 1, 1, 2, accent);
  plot(ctx, 13, 1, 2, 1, accent);
  plot(ctx, 14, 1, 1, 2, accent);
  plot(ctx, 1, 14, 2, 1, accent);
  plot(ctx, 1, 13, 1, 2, accent);
  plot(ctx, 13, 14, 2, 1, accent);
  plot(ctx, 14, 13, 1, 2, accent);
  return makePixelTexture(canvas);
}

function createGhostBoxTexture(valid: boolean): CanvasTexture {
  const { canvas, ctx } = makeCanvas(16, 16);
  const border = valid ? LINE : INK;
  const fill = valid ? 'rgba(95, 145, 116, 0.46)' : 'rgba(183, 114, 104, 0.52)';
  const dither = valid ? 'rgba(157, 186, 130, 0.52)' : 'rgba(163, 71, 83, 0.56)';
  plot(ctx, 0, 0, 16, 16, fill);
  for (let y = 1; y < 15; y++) {
    for (let x = 1; x < 15; x++) {
      if ((x + y) % 2 === 0) plot(ctx, x, y, 1, 1, dither);
    }
  }
  plot(ctx, 0, 0, 16, 1, border);
  plot(ctx, 0, 15, 16, 1, border);
  plot(ctx, 0, 0, 1, 16, border);
  plot(ctx, 15, 0, 1, 16, border);
  // Crisp cream pixel corner pips
  plot(ctx, 1, 1, 1, 1, CREAM);
  plot(ctx, 14, 1, 1, 1, CREAM);
  plot(ctx, 1, 14, 1, 1, CREAM);
  plot(ctx, 14, 14, 1, 1, CREAM);
  return makePixelTexture(canvas);
}

function createInteractionDotTexture(): CanvasTexture {
  const { canvas, ctx } = makeCanvas(8, 8);
  drawPattern(ctx, 0, 0, [
    '...OO...',
    '..OCCO..',
    '.OCCCCO.',
    'OCCCCCCO',
    'OCCCCCCO',
    '.OCCCCO.',
    '..OCCO..',
    '...OO...',
  ], { O: LINE, C: CREAM });
  return makePixelTexture(canvas);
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
 * pixel-art plates on pass & tables, dirty badges, station work progress rings,
 * steam/sparkle accents, worn/broken badges, pixel selection/hover/place ghosts,
 * and floating cash/reputation popups.
 */
export class FloorVisuals {
  readonly root = new Group();
  private readonly popups = new PopupTracker();

  // Shared geometries & materials for crisp Picture P diorama plates/dishes
  private readonly rimGeo = new CylinderGeometry(0.175, 0.145, 0.02, 8);
  private readonly plateGeo = new CylinderGeometry(0.155, 0.125, 0.032, 8);
  private readonly foodGeo = new BoxGeometry(0.14, 0.048, 0.12);
  private readonly garnishGeo = new BoxGeometry(0.055, 0.03, 0.055);
  private readonly highlightGeo = new BoxGeometry(0.04, 0.022, 0.04);
  private readonly smudgeGeo = new BoxGeometry(0.09, 0.016, 0.07);

  private readonly cleanPlateTex = createPlateTexture(false);
  private readonly dirtyPlateTex = createPlateTexture(true);
  private readonly rimMat = new MeshLambertMaterial({ color: LINE });
  private readonly cleanPlateMat = new MeshLambertMaterial({ map: this.cleanPlateTex });
  private readonly dirtyPlateMat = new MeshLambertMaterial({ map: this.dirtyPlateTex });
  private readonly foodMat = new MeshLambertMaterial({ color: CORAL });
  private readonly garnishMat = new MeshLambertMaterial({ color: LEAF });
  private readonly highlightMat = new MeshLambertMaterial({ color: SEA_GLASS.highlight });
  private readonly smudgeMat = new MeshLambertMaterial({ color: '#7d5c4c' });

  // Shared geometries, pixel textures & materials for tile highlights and placement ghost
  private readonly tilePlane = new PlaneGeometry(0.98, 0.98);
  private readonly dotPlane = new PlaneGeometry(0.32, 0.32);
  private readonly unitBox = new BoxGeometry(1, 1, 1);

  private readonly hoverTex = createTileOverlayTexture('hover');
  private readonly selectTex = createTileOverlayTexture('select');
  private readonly moveSourceTex = createTileOverlayTexture('move');
  private readonly removeHoverTex = createTileOverlayTexture('remove');
  private readonly ghostTileValidTex = createTileOverlayTexture('ghost_valid');
  private readonly ghostTileInvalidTex = createTileOverlayTexture('ghost_invalid');
  private readonly ghostBoxValidTex = createGhostBoxTexture(true);
  private readonly ghostBoxInvalidTex = createGhostBoxTexture(false);
  private readonly interactionDotTex = createInteractionDotTexture();

  private readonly hoverMat = new MeshBasicMaterial({ map: this.hoverTex, transparent: true, depthWrite: false });
  private readonly selectMat = new MeshBasicMaterial({ map: this.selectTex, transparent: true, depthWrite: false });
  private readonly moveSourceMat = new MeshBasicMaterial({ map: this.moveSourceTex, transparent: true, depthWrite: false });
  private readonly removeHoverMat = new MeshBasicMaterial({ map: this.removeHoverTex, transparent: true, depthWrite: false });
  private readonly ghostValidMat = new MeshBasicMaterial({ map: this.ghostBoxValidTex, transparent: true, depthWrite: false });
  private readonly ghostInvalidMat = new MeshBasicMaterial({ map: this.ghostBoxInvalidTex, transparent: true, depthWrite: false });
  private readonly ghostTileValidMat = new MeshBasicMaterial({ map: this.ghostTileValidTex, transparent: true, depthWrite: false });
  private readonly ghostTileInvalidMat = new MeshBasicMaterial({ map: this.ghostTileInvalidTex, transparent: true, depthWrite: false });
  private readonly interactionDotMat = new MeshBasicMaterial({ map: this.interactionDotTex, transparent: true, depthWrite: false });

  // Badge textures & materials (NearestFilter pixel-art)
  private readonly wornTex = createBadgeTexture('worn');
  private readonly brokenTex = createBadgeTexture('broken');
  private readonly dirtyTex = createBadgeTexture('dirty');
  private readonly wornMat = new SpriteMaterial({ map: this.wornTex, transparent: true, depthTest: false });
  private readonly brokenMat = new SpriteMaterial({ map: this.brokenTex, transparent: true, depthTest: false });
  private readonly dirtyMat = new SpriteMaterial({ map: this.dirtyTex, transparent: true, depthTest: false });

  // Steam & sparkle pixel-art accent frames
  private readonly steam = createAccentFrames(STEAM_FRAMES, { C: CREAM, m: SEA_GLASS.grain });
  private readonly sparkle = createAccentFrames(SPARKLE_FRAMES, {
    C: CREAM, L: LINE, A: AMBER, S: SEA_GLASS.sky,
  });

  // Cached popup textures by `${tone}:${text}`
  private readonly popupTextures = new Map<string, PopupCacheEntry>();

  // Pools
  private readonly platePool: PlateVisualGroup[] = [];
  private readonly badgePool: Sprite[] = [];
  private readonly ringPool: ProgressRingSlot[] = [];
  private readonly accentPool: Sprite[] = [];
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
    let accentCount = 0;
    let popupCount = 0;
    let tileHighlightCount = 0;
    let dotCount = 0;

    const animTime = snapshot.tick + alpha;

    // 1. Plates on pass (+ subtle rising pixel steam on hot plated dishes)
    const passDishes = derivePassDishes(snapshot, site);
    for (let i = 0; i < passDishes.length; i++) {
      const dish = passDishes[i]!;
      const slot = this.acquirePlate(plateCount++);
      slot.root.visible = true;
      slot.root.position.set(dish.x, dish.y, dish.z);
      slot.root.rotation.set(0, 0, 0);
      slot.plate.material = this.cleanPlateMat;
      slot.food.visible = true;
      slot.garnish.visible = true;
      slot.highlight.visible = true;
      slot.smudge.visible = false;

      const steamSprite = this.acquireAccent(accentCount++);
      const frame = Math.floor(animTime * 0.22 + i) % this.steam.materials.length;
      const bob = ((animTime * 0.08 + i * 0.37) % 1) * 0.14;
      steamSprite.material = this.steam.materials[frame]!;
      steamSprite.visible = true;
      steamSprite.position.set(dish.x, dish.y + 0.22 + bob, dish.z);
      steamSprite.scale.set(0.26, 0.26, 1);
    }

    // 2. Active work progress rings + steam (cooking) / sparkle (cleaning) accents
    const rings = deriveWorkIndicators(snapshot, site, alpha);
    const clearingTableIds = new Set<string>();
    for (const w of Object.values(snapshot.service.work)) {
      if (w.started && w.kind === 'clear_table' && w.tableId) clearingTableIds.add(w.tableId);
    }
    for (let i = 0; i < rings.length; i++) {
      const item = rings[i]!;
      const slot = this.acquireRing(ringCount++);
      const step = Math.round(item.progress * 24);
      const key = `${item.kind}:${step}`;
      if (slot.lastKey !== key) {
        drawProgressRing(slot.ctx, item);
        slot.texture.needsUpdate = true;
        slot.lastKey = key;
      }
      slot.sprite.visible = true;
      slot.sprite.position.set(item.x, item.y, item.z);
      slot.sprite.scale.set(0.54, 0.54, 1);

      if (item.kind === 'cook_order') {
        const wisp = this.acquireAccent(accentCount++);
        const frame = Math.floor(animTime * 0.28 + i) % this.steam.materials.length;
        const bob = ((animTime * 0.12 + i * 0.31) % 1) * 0.18;
        wisp.material = this.steam.materials[frame]!;
        wisp.visible = true;
        wisp.position.set(item.x + 0.18, item.y - 0.16 + bob, item.z - 0.12);
        wisp.scale.set(0.34, 0.34, 1);
      } else if (item.kind === 'wash_dishes' || item.kind === 'clear_table') {
        const spark = this.acquireAccent(accentCount++);
        const frame = Math.floor(animTime * 0.3 + i) % this.sparkle.materials.length;
        const bob = Math.sin(animTime * 0.45 + i) * 0.05;
        spark.material = this.sparkle.materials[frame]!;
        spark.visible = true;
        spark.position.set(item.x + 0.24, item.y + 0.16 + bob, item.z - 0.18);
        spark.scale.set(0.32, 0.32, 1);
      }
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
        slot.highlight.visible = !p.dirty;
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
    const pulse = Math.sin(animTime * 0.35) * 0.04;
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

    // 5. Floating pay / walkout popups (crisp pixel bitmap font)
    const popups = this.popups.sync(snapshot, site, alpha);
    for (const pop of popups) {
      const sprite = this.acquirePopup(popupCount++);
      const texKey = `${pop.tone}:${pop.text}`;
      let entry = this.popupTextures.get(texKey);
      if (!entry) {
        entry = createPopupTexture(pop.text, pop.tone);
        this.popupTextures.set(texKey, entry);
      }
      const mat = sprite.material as SpriteMaterial;
      if (mat.map !== entry.texture) {
        mat.map = entry.texture;
        mat.needsUpdate = true;
      }
      mat.opacity = pop.opacity;
      sprite.visible = true;
      sprite.position.set(pop.x, pop.y, pop.z);
      const h = 0.38;
      sprite.scale.set(h * entry.aspect, h, 1);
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
    for (let i = accentCount; i < this.accentPool.length; i++) this.accentPool[i]!.visible = false;
    for (let i = popupCount; i < this.popupPool.length; i++) this.popupPool[i]!.visible = false;
    for (let i = tileHighlightCount; i < this.tileHighlightPool.length; i++) this.tileHighlightPool[i]!.visible = false;
    for (let i = dotCount; i < this.interactionDotPool.length; i++) this.interactionDotPool[i]!.visible = false;
  }

  dispose(): void {
    this.popups.reset();
    this.root.clear();

    // Plate geometries, textures & materials
    this.rimGeo.dispose();
    this.plateGeo.dispose();
    this.foodGeo.dispose();
    this.garnishGeo.dispose();
    this.highlightGeo.dispose();
    this.smudgeGeo.dispose();
    this.cleanPlateTex.dispose();
    this.dirtyPlateTex.dispose();
    this.rimMat.dispose();
    this.cleanPlateMat.dispose();
    this.dirtyPlateMat.dispose();
    this.foodMat.dispose();
    this.garnishMat.dispose();
    this.highlightMat.dispose();
    this.smudgeMat.dispose();

    // Tile overlay & ghost geometries, textures & materials
    this.tilePlane.dispose();
    this.dotPlane.dispose();
    this.unitBox.dispose();
    this.hoverTex.dispose();
    this.selectTex.dispose();
    this.moveSourceTex.dispose();
    this.removeHoverTex.dispose();
    this.ghostTileValidTex.dispose();
    this.ghostTileInvalidTex.dispose();
    this.ghostBoxValidTex.dispose();
    this.ghostBoxInvalidTex.dispose();
    this.interactionDotTex.dispose();
    this.hoverMat.dispose();
    this.selectMat.dispose();
    this.moveSourceMat.dispose();
    this.removeHoverMat.dispose();
    this.ghostValidMat.dispose();
    this.ghostInvalidMat.dispose();
    this.ghostTileValidMat.dispose();
    this.ghostTileInvalidMat.dispose();
    this.interactionDotMat.dispose();

    // Badges
    this.wornTex.dispose();
    this.brokenTex.dispose();
    this.dirtyTex.dispose();
    this.wornMat.dispose();
    this.brokenMat.dispose();
    this.dirtyMat.dispose();

    // Steam & sparkle frames
    for (const tex of this.steam.textures) tex.dispose();
    for (const mat of this.steam.materials) mat.dispose();
    for (const tex of this.sparkle.textures) tex.dispose();
    for (const mat of this.sparkle.materials) mat.dispose();

    // Pooled dynamic resources
    for (const slot of this.ringPool) {
      slot.texture.dispose();
      slot.material.dispose();
    }
    this.ringPool.length = 0;
    this.platePool.length = 0;
    this.badgePool.length = 0;
    this.accentPool.length = 0;
    this.tileHighlightPool.length = 0;
    this.interactionDotPool.length = 0;
    for (const sprite of this.popupPool) sprite.material.dispose();
    this.popupPool.length = 0;
    for (const entry of this.popupTextures.values()) entry.texture.dispose();
    this.popupTextures.clear();
  }

  private acquirePlate(index: number): PlateVisualGroup {
    let slot = this.platePool[index];
    if (!slot) {
      const root = new Group();
      const rim = new Mesh(this.rimGeo, this.rimMat);
      rim.position.y = 0.01;
      const plate = new Mesh(this.plateGeo, this.cleanPlateMat);
      plate.position.y = 0.022;
      const food = new Mesh(this.foodGeo, this.foodMat);
      food.position.y = 0.056;
      const garnish = new Mesh(this.garnishGeo, this.garnishMat);
      garnish.position.set(0.025, 0.088, -0.015);
      const highlight = new Mesh(this.highlightGeo, this.highlightMat);
      highlight.position.set(-0.025, 0.084, 0.02);
      const smudge = new Mesh(this.smudgeGeo, this.smudgeMat);
      smudge.position.set(0.015, 0.042, 0.01);
      root.add(rim, plate, food, garnish, highlight, smudge);
      this.root.add(root);
      slot = { root, rim, plate, food, garnish, highlight, smudge };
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

  private acquireAccent(index: number): Sprite {
    let sprite = this.accentPool[index];
    if (!sprite) {
      sprite = new Sprite(this.steam.materials[0]!);
      sprite.renderOrder = 8;
      this.accentPool.push(sprite);
      this.root.add(sprite);
    }
    return sprite;
  }

  private acquireRing(index: number): ProgressRingSlot {
    let slot = this.ringPool[index];
    if (!slot) {
      const { canvas, ctx } = makeCanvas(24, 24);
      const texture = makePixelTexture(canvas);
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
