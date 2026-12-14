import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { IsoCamera } from '../../src/render/isoCamera';

function screenPoint(camera: IsoCamera, x: number, z: number, width: number, height: number) {
  const point = new Vector3(x, 0.52, z).project(camera.camera);
  return {
    x: ((point.x + 1) / 2) * width,
    y: ((1 - point.y) / 2) * height,
  };
}

describe('iso camera chrome', () => {
  it('keeps a symmetric frustum when the HUD covers nothing', () => {
    const camera = new IsoCamera();
    camera.resize(1000, 800);
    camera.fit(12, 11);
    expect(camera.camera.left).toBeCloseTo(-camera.camera.right, 5);
    expect(camera.camera.bottom).toBeCloseTo(-camera.camera.top, 5);
    const center = screenPoint(camera, 6, 5.5, 1000, 800);
    expect(center.x).toBeCloseTo(500, 0);
    expect(center.y).toBeCloseTo(400, 0);
  });

  it('moves the floor into the gap between side panels', () => {
    const width = 1200;
    const height = 800;
    const camera = new IsoCamera();
    camera.resize(width, height);
    camera.fit(12, 11);
    const before = camera.camera.right - camera.camera.left;
    const chrome = { left: 340, right: 360, top: 72, bottom: 88 };
    camera.setChrome(chrome);
    expect(camera.camera.right - camera.camera.left).toBeGreaterThan(before);
    const center = screenPoint(camera, 6, 5.5, width, height);
    expect(center.x).toBeCloseTo((chrome.left + width - chrome.right) / 2, 0);
    expect(center.y).toBeCloseTo((chrome.top + height - chrome.bottom) / 2, 0);
  });
});
