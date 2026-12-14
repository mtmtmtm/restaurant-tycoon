import { MathUtils, OrthographicCamera, Vector3 } from 'three';

export interface IsoView {
  /** Scene offset along the screen axes, in world units. Positive y is down. */
  pan: { x: number; y: number };
  /** Multiplier relative to the fitted floor. */
  zoom: number;
}

/** Pixels of HUD covering the canvas edges. The floor is fitted into what remains. */
export interface ViewChrome {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const EMPTY_CHROME: ViewChrome = { left: 0, right: 0, top: 0, bottom: 0 };

const DIRECTION = new Vector3(1, 1, 1).normalize();
const RIGHT = new Vector3(1, 0, -1).normalize();
const UP = new Vector3().crossVectors(DIRECTION, RIGHT);

export class IsoCamera {
  readonly camera = new OrthographicCamera();
  private readonly target = new Vector3();
  private width = 1;
  private height = 1;
  private floorWidth = 1;
  private floorHeight = 1;
  private view: IsoView = { pan: { x: 0, y: 0 }, zoom: 1 };
  private chrome: ViewChrome = { ...EMPTY_CHROME };

  resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.update();
  }

  fit(width: number, height: number): void {
    this.floorWidth = width;
    this.floorHeight = height;
    this.update();
  }

  /** Inset the fitted floor so side panels, the top bar, and the dock do not cover it. */
  setChrome(chrome: ViewChrome): void {
    this.chrome = {
      left: Math.max(0, chrome.left),
      right: Math.max(0, chrome.right),
      top: Math.max(0, chrome.top),
      bottom: Math.max(0, chrome.bottom),
    };
    this.update();
  }

  setView({ pan, zoom }: IsoView): void {
    this.view = { pan: { ...pan }, zoom: MathUtils.clamp(zoom, 0.5, 3.5) };
    this.update();
  }

  drag(dx: number, dy: number, zoomFactor = 1): void {
    const unitsPerPixel = (this.camera.top - this.camera.bottom) / this.height;
    this.setView({
      pan: { x: this.view.pan.x + dx * unitsPerPixel, y: this.view.pan.y + dy * unitsPerPixel },
      zoom: this.view.zoom * zoomFactor,
    });
  }

  private update(): void {
    const width = this.width;
    const height = this.height;
    let { left: insetL, right: insetR, top: insetT, bottom: insetB } = this.chrome;
    const maxX = Math.max(1, width - 48);
    const maxY = Math.max(1, height - 48);
    if (insetL + insetR > maxX) {
      const scale = maxX / Math.max(1, insetL + insetR);
      insetL *= scale;
      insetR *= scale;
    }
    if (insetT + insetB > maxY) {
      const scale = maxY / Math.max(1, insetT + insetB);
      insetT *= scale;
      insetB *= scale;
    }
    const usableW = Math.max(1, width - insetL - insetR);
    const usableH = Math.max(1, height - insetT - insetB);
    const aspect = usableW / usableH;
    const span = this.floorWidth + this.floorHeight;
    const projectedWidth = span * RIGHT.x + 1.9;
    const projectedHeight = span * -UP.x + 2.6;
    const halfH = Math.max(projectedWidth / aspect, projectedHeight) / (2 * this.view.zoom);
    const worldPerPixel = (2 * halfH) / usableH;
    const fullHalfH = (worldPerPixel * height) / 2;
    const fullHalfW = (worldPerPixel * width) / 2;
    // Shift the frustum so the floor center lands in the uncovered rectangle, not the canvas center.
    const shiftX = width > 0 ? (-fullHalfW * (insetL - insetR)) / width : 0;
    const shiftY = height > 0 ? (-fullHalfH * (insetB - insetT)) / height : 0;
    const { camera } = this;
    camera.left = -fullHalfW + shiftX;
    camera.right = fullHalfW + shiftX;
    camera.bottom = -fullHalfH + shiftY;
    camera.top = fullHalfH + shiftY;
    camera.near = 0.1;
    camera.far = span * 4 + 40;
    this.target.set(this.floorWidth / 2, 0.52, this.floorHeight / 2)
      .addScaledVector(RIGHT, -this.view.pan.x)
      .addScaledVector(UP, this.view.pan.y);
    camera.position.copy(this.target).addScaledVector(DIRECTION, span * 2 + 20);
    camera.lookAt(this.target);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }
}
