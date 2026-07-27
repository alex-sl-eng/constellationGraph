export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** World→screen transform: uniform scale plus translation, in CSS pixels. */
export class Camera {
  scale = 1;
  tx = 0;
  ty = 0;
  width = 1;
  height = 1;

  setViewport(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
  }

  toScreenX(x: number): number {
    return x * this.scale + this.tx;
  }

  toScreenY(y: number): number {
    return y * this.scale + this.ty;
  }

  toWorldX(sx: number): number {
    return (sx - this.tx) / this.scale;
  }

  toWorldY(sy: number): number {
    return (sy - this.ty) / this.scale;
  }

  panBy(dx: number, dy: number): void {
    this.tx += dx;
    this.ty += dy;
  }

  /** Zoom keeping the world point under (sx, sy) fixed. */
  zoomAt(sx: number, sy: number, factor: number, min = 0.02, max = 12): void {
    const next = clamp(this.scale * factor, min, max);
    const applied = next / this.scale;
    this.tx = sx - (sx - this.tx) * applied;
    this.ty = sy - (sy - this.ty) * applied;
    this.scale = next;
  }

  /** Frame the given bounds with padding, in CSS pixels. */
  fit(bounds: Bounds, padding = 60): void {
    const w = Math.max(1e-3, bounds.maxX - bounds.minX);
    const h = Math.max(1e-3, bounds.maxY - bounds.minY);
    this.scale = clamp(
      Math.min((this.width - padding * 2) / w, (this.height - padding * 2) / h),
      0.02,
      3,
    );
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    this.tx = this.width / 2 - cx * this.scale;
    this.ty = this.height / 2 - cy * this.scale;
  }

  /** Visible world rectangle, expanded by `pad` screen pixels for cheap culling. */
  viewBounds(pad = 64): Bounds {
    return {
      minX: this.toWorldX(-pad),
      minY: this.toWorldY(-pad),
      maxX: this.toWorldX(this.width + pad),
      maxY: this.toWorldY(this.height + pad),
    };
  }
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}
