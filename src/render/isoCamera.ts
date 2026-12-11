import { MathUtils, OrthographicCamera, Vector3 } from 'three';

export interface IsoView {
  /** Scene offset along the screen axes, in world units. Positive y is down. */
  pan: { x: number; y: number };
  /** Multiplier relative to the fitted floor. */
  zoom: number;
}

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
    const aspect = this.width / this.height;
    const span = this.floorWidth + this.floorHeight;
    const projectedWidth = span * RIGHT.x + 1.9;
    const projectedHeight = span * -UP.x + 2.6;
    const halfHeight = Math.max(projectedWidth / aspect, projectedHeight) / (2 * this.view.zoom);
    const { camera } = this;
    camera.left = -halfHeight * aspect;
    camera.right = halfHeight * aspect;
    camera.bottom = -halfHeight;
    camera.top = halfHeight;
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
