import { describe, expect, it } from 'vitest';
import {
  CHARACTER_HEIGHT, CHARACTER_WIDTH, GUEST_VARIANTS, METER_HEIGHT, METER_WIDTH,
  drawCharacter, drawPatienceMeter, meterFill, mirrored, polygon, type CharacterSpec, type Plot,
} from '../../src/render/billboards';

function raster(width: number, height: number) {
  const pixels: (string | null)[][] = Array.from({ length: height }, () => Array<string | null>(width).fill(null));
  let outOfBounds = 0;
  const plot: Plot = (x, y, w, h, color) => {
    for (let py = y; py < y + h; py++) {
      for (let px = x; px < x + w; px++) {
        if (px < 0 || py < 0 || px >= width || py >= height) outOfBounds++;
        else pixels[py]![px] = color;
      }
    }
  };
  const colors = () => new Set(pixels.flat().filter((c): c is string => c !== null));
  const rowsWith = () => pixels.map((row, y) => (row.some(Boolean) ? y : -1)).filter((y) => y >= 0);
  return { pixels, plot, colors, rowsWith, get outOfBounds() { return outOfBounds; } };
}

function draw(spec: Partial<CharacterSpec> & Pick<CharacterSpec, 'kind'>) {
  const r = raster(CHARACTER_WIDTH, CHARACTER_HEIGHT);
  const full: CharacterSpec = { variant: 0, pose: 'standing', facing: 1, ...spec };
  drawCharacter(mirrored(r.plot, CHARACTER_WIDTH, full.facing), full);
  return r;
}

describe('P · Service Uniform billboards', () => {
  it('scan-converts polygons into whole-pixel rows', () => {
    const r = raster(8, 8);
    polygon(r.plot, [[1, 1], [5, 1], [5, 4], [1, 4]], '#000000');
    expect(r.rowsWith()).toEqual([1, 2, 3]);
    expect(r.pixels[2]!.filter(Boolean)).toHaveLength(4);
  });

  it('draws every character inside the canvas', () => {
    for (const kind of ['waiter', 'chef', 'cleaner', 'guest'] as const) {
      for (const pose of ['standing', 'sitting'] as const) {
        for (const facing of [1, -1] as const) {
          const r = draw({ kind, pose, facing });
          expect(r.outOfBounds, `${kind} ${pose} ${facing}`).toBe(0);
          expect(r.colors().size).toBeGreaterThan(8);
        }
      }
    }
  });

  it('dresses the waiter in the approved P uniform with a tray', () => {
    const colors = draw({ kind: 'waiter' }).colors();
    for (const c of ['#273f4e', '#fff7e4', '#cf6f68', '#394450', '#38323b', '#cdd8c8']) expect(colors).toContain(c);
  });

  it('gives the chef a toque, neckerchief and apron and the cleaner gloves and overalls', () => {
    const chef = draw({ kind: 'chef' });
    expect(chef.colors()).toContain('#cf6f68');
    expect(Math.min(...chef.rowsWith())).toBeLessThan(Math.min(...draw({ kind: 'waiter' }).rowsWith()) - 4);
    const cleaner = draw({ kind: 'cleaner' }).colors();
    for (const c of ['#6f9e95', '#aecbc3', '#f0c46c', '#b98571']) expect(cleaner).toContain(c);
  });

  it('uses the rose P sweater for the first guest variant and a shorter seated pose', () => {
    expect(GUEST_VARIANTS[0]!.sweater).toBe('#a05266');
    const standing = draw({ kind: 'guest' });
    const seated = draw({ kind: 'guest', pose: 'sitting' });
    expect(standing.colors()).toContain('#a05266');
    expect(seated.colors()).toContain('#783d53');
    expect(Math.min(...seated.rowsWith())).toBeGreaterThan(Math.min(...standing.rowsWith()));
  });

  it('mirrors pixels when facing the other way', () => {
    const right = draw({ kind: 'waiter', facing: 1 }).pixels;
    const left = draw({ kind: 'waiter', facing: -1 }).pixels;
    expect(left.map((row) => [...row].reverse())).toEqual(right);
  });

  it('draws the framed speech-bubble meter with an amber → red fill', () => {
    const r = raster(METER_WIDTH, METER_HEIGHT);
    drawPatienceMeter(r.plot, 0.55);
    expect(r.outOfBounds).toBe(0);
    expect(r.pixels[0]![0]).toBeNull();
    expect(r.pixels[1]![1]).toBe('#fcf2d7');
    expect(r.pixels[11]![18]).toBe('#344449');
    expect(meterFill(1)).toEqual({ width: 22, fill: '#e6a954', highlight: '#ffd483' });
    expect(meterFill(0.1).fill).toBe('#d44743');
    expect(meterFill(0).width).toBe(0);
    const full = raster(METER_WIDTH, METER_HEIGHT);
    drawPatienceMeter(full.plot, 1);
    expect(full.pixels[3]![10]).toBe('#ffd483');
    expect(full.pixels[4]![31]).toBe('#e6a954');
  });
});
