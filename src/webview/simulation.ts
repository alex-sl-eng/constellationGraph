import { Quadtree } from "./quadtree.ts";

export interface SimParams {
  /** Obsidian's four forces, all normalised to roughly 0..1 in the UI. */
  centerForce: number;
  repelForce: number;
  linkForce: number;
  linkDistance: number;
}

export const DEFAULT_PARAMS: SimParams = {
  centerForce: 0.3,
  repelForce: 0.4,
  linkForce: 0.6,
  linkDistance: 60,
};

const ALPHA_MIN = 0.001;
const ALPHA_DECAY = 1 - Math.pow(ALPHA_MIN, 1 / 400);
const VELOCITY_DECAY = 0.4;
const THETA2 = 0.81; // theta = 0.9
const REPEL_SCALE = 900;

/**
 * Velocity-Verlet force layout over typed arrays.
 *
 * All state is flat and preallocated: a tick allocates nothing, which keeps the worker off the GC
 * and makes frame times stable on large graphs.
 */
export class Simulation {
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;

  private readonly degree: Float32Array;
  private bias: Float32Array;
  private stiffness: Float32Array;
  private readonly pinned: Uint8Array;
  private readonly tree = new Quadtree();
  private params: SimParams = { ...DEFAULT_PARAMS };
  private alphaValue = 1;
  private alphaTarget = 0;

  readonly n: number;
  private edgeSrc: Uint32Array;
  private edgeDst: Uint32Array;
  /** Nodes taking part in the layout; `undefined` means all of them. */
  private active: Uint32Array | undefined;
  private activeCount: number;

  constructor(n: number, edgeSrc: Uint32Array, edgeDst: Uint32Array, positions?: Float32Array) {
    this.n = n;
    this.edgeSrc = edgeSrc;
    this.edgeDst = edgeDst;
    this.activeCount = n;
    this.x = new Float32Array(n);
    this.y = new Float32Array(n);
    this.vx = new Float32Array(n);
    this.vy = new Float32Array(n);
    this.pinned = new Uint8Array(n);
    this.degree = new Float32Array(n);
    this.bias = new Float32Array(edgeSrc.length);
    this.stiffness = new Float32Array(edgeSrc.length);
    this.computeLinkWeights();

    if (positions && positions.length >= n * 2) {
      for (let i = 0; i < n; i++) {
        this.x[i] = positions[i * 2];
        this.y[i] = positions[i * 2 + 1];
      }
    }
    // Seed every node that arrived without a position. Callers normally supply a full buffer in
    // which unknown nodes are still (0, 0); leaving those stacked on the origin collapses the whole
    // layout into a single point that repulsion can barely separate.
    this.seedPhyllotaxis();
  }

  /**
   * Restrict the layout to a filtered subgraph.
   *
   * The local graph and every filter toggle change which nodes are on screen; simulating only those
   * keeps hidden nodes from distorting the visible layout (and is proportionally cheaper).
   * Positions stay indexed by the full graph, so nothing downstream needs remapping.
   */
  setSubgraph(active: Uint32Array | undefined, edgeSrc: Uint32Array, edgeDst: Uint32Array): void {
    this.active = active;
    this.activeCount = active ? active.length : this.n;
    this.edgeSrc = edgeSrc;
    this.edgeDst = edgeDst;
    if (this.bias.length < edgeSrc.length) {
      this.bias = new Float32Array(edgeSrc.length);
      this.stiffness = new Float32Array(edgeSrc.length);
    }
    this.computeLinkWeights();
  }

  /** d3-force's link bias and stiffness: hubs move less than leaves. */
  private computeLinkWeights(): void {
    const m = this.edgeSrc.length;
    this.degree.fill(0);
    for (let e = 0; e < m; e++) {
      this.degree[this.edgeSrc[e]]++;
      this.degree[this.edgeDst[e]]++;
    }
    for (let e = 0; e < m; e++) {
      const s = this.degree[this.edgeSrc[e]];
      const t = this.degree[this.edgeDst[e]];
      this.bias[e] = s / (s + t);
      this.stiffness[e] = 1 / Math.max(1, Math.min(s, t));
    }
  }

  /** Phyllotaxis spiral: even, deterministic, and much faster to untangle than random noise. */
  private seedPhyllotaxis(): void {
    const radius = 12;
    const angle = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < this.n; i++) {
      const r = radius * Math.sqrt(0.5 + i);
      const a = angle * i;
      if (this.x[i] === 0 && this.y[i] === 0) {
        this.x[i] = r * Math.cos(a);
        this.y[i] = r * Math.sin(a);
      }
    }
  }

  get alpha(): number {
    return this.alphaValue;
  }

  /** Number of nodes currently taking part in the layout. */
  get size(): number {
    return this.activeCount;
  }

  get settled(): boolean {
    return this.alphaValue < ALPHA_MIN;
  }

  setParams(params: Partial<SimParams>): void {
    this.params = { ...this.params, ...params };
  }

  reheat(alpha = 0.6): void {
    this.alphaValue = Math.max(this.alphaValue, alpha);
  }

  pin(index: number, x: number, y: number): void {
    if (index < 0 || index >= this.n) return;
    this.pinned[index] = 1;
    this.x[index] = x;
    this.y[index] = y;
    this.vx[index] = 0;
    this.vy[index] = 0;
  }

  unpin(index: number): void {
    if (index >= 0 && index < this.n) this.pinned[index] = 0;
  }

  unpinAll(): void {
    this.pinned.fill(0);
  }

  /** Advance one tick. Returns the new alpha. */
  step(): number {
    const { x, y, vx, vy } = this;
    const active = this.active;
    const count = this.activeCount;
    if (count === 0) return (this.alphaValue = 0);

    this.alphaValue += (this.alphaTarget - this.alphaValue) * ALPHA_DECAY;
    const alpha = this.alphaValue;
    const { centerForce, repelForce, linkForce, linkDistance } = this.params;

    this.tree.build(x, y, count, active);
    this.tree.applyRepulsion(x, y, vx, vy, count, -repelForce * REPEL_SCALE, THETA2, alpha, active);

    const m = this.edgeSrc.length;
    for (let e = 0; e < m; e++) {
      const s = this.edgeSrc[e];
      const t = this.edgeDst[e];
      let dx = x[t] + vx[t] - x[s] - vx[s];
      let dy = y[t] + vy[t] - y[s] - vy[s];
      let d = Math.sqrt(dx * dx + dy * dy);
      if (d === 0) {
        dx = 1e-3;
        dy = 1e-3;
        d = Math.SQRT2 * 1e-3;
      }
      const k = ((d - linkDistance) / d) * alpha * linkForce * this.stiffness[e];
      const fx = dx * k;
      const fy = dy * k;
      const bias = this.bias[e];
      vx[t] -= fx * bias;
      vy[t] -= fy * bias;
      vx[s] += fx * (1 - bias);
      vy[s] += fy * (1 - bias);
    }

    const gravity = centerForce * alpha * 0.1;
    for (let k = 0; k < count; k++) {
      const i = active ? active[k] : k;
      if (this.pinned[i]) {
        vx[i] = 0;
        vy[i] = 0;
        continue;
      }
      vx[i] -= x[i] * gravity;
      vy[i] -= y[i] * gravity;
      vx[i] *= 1 - VELOCITY_DECAY;
      vy[i] *= 1 - VELOCITY_DECAY;
      x[i] += vx[i];
      y[i] += vy[i];
    }

    return this.alphaValue;
  }

  /** Copy live positions into an interleaved [x0,y0,x1,y1,…] buffer. */
  writePositions(out: Float32Array): void {
    for (let i = 0; i < this.n; i++) {
      out[i * 2] = this.x[i];
      out[i * 2 + 1] = this.y[i];
    }
  }
}
