import type { Camera } from "./camera.ts";

export interface LabelOptions {
  positions: Float32Array;
  /** Node indices in draw priority order (highest degree first). */
  order: Uint32Array;
  visible: Uint8Array;
  labels: string[];
  radiusOf: (index: number) => number;
  camera: Camera;
  cap: number;
  opacity: number;
  color: string;
  /** When set, only these nodes are labelled (hover focus). */
  focus: Set<number> | null;
}

/**
 * Labels are drawn on a 2D overlay rather than as GPU text.
 *
 * Text is the one part of the graph that does not scale with node count: at any useful zoom only a
 * few hundred labels are legible, so the layer culls to the viewport, walks nodes in degree order
 * and stops at a hard cap. Cost is bounded by the cap, not by the size of the graph.
 */
export class LabelLayer {
  private readonly ctx: CanvasRenderingContext2D;
  private dpr = 1;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) throw new Error("2D canvas context unavailable for labels");
    this.ctx = ctx;
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    this.dpr = dpr;
    const width = Math.max(1, Math.round(cssWidth * dpr));
    const height = Math.max(1, Math.round(cssHeight * dpr));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  clear(): void {
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  render(options: LabelOptions): number {
    const { camera, positions, order, visible, labels, cap, opacity, color, focus } = options;
    const ctx = this.ctx;
    this.clear();
    if (opacity <= 0.01 || cap <= 0) return 0;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalAlpha = opacity;
    ctx.fillStyle = color;
    ctx.font = "11px var(--vscode-font-family, system-ui), system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";

    const width = camera.width;
    const height = camera.height;
    let drawn = 0;

    for (let k = 0; k < order.length && drawn < cap; k++) {
      const i = order[k];
      if (!visible[i]) continue;
      if (focus && !focus.has(i)) continue;
      const sx = camera.toScreenX(positions[i * 2]);
      if (sx < -80 || sx > width + 80) continue;
      const sy = camera.toScreenY(positions[i * 2 + 1]);
      if (sy < -30 || sy > height + 30) continue;
      const radius = Math.min(90, Math.max(1.2, options.radiusOf(i) * camera.scale));
      ctx.fillText(labels[i], sx, sy + radius + 3, 180);
      drawn++;
    }

    ctx.globalAlpha = 1;
    return drawn;
  }
}
