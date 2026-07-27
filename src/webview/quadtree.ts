/**
 * Flat-array Barnes–Hut quadtree for n-body repulsion.
 *
 * Everything lives in preallocated typed arrays that grow geometrically and are reused between
 * ticks, so a steady-state simulation performs zero allocations. Centres of mass are accumulated
 * during insertion, which removes the usual bottom-up aggregation pass.
 */
export class Quadtree {
  private capacity = 0;
  private count = 0;
  private children: Int32Array = new Int32Array(0); // 4 per cell, -1 = empty
  private point: Int32Array = new Int32Array(0); // leaf body index, -1 = none
  private mass: Float32Array = new Float32Array(0);
  private sumX: Float32Array = new Float32Array(0);
  private sumY: Float32Array = new Float32Array(0);
  private minX: Float32Array = new Float32Array(0);
  private minY: Float32Array = new Float32Array(0);
  private half: Float32Array = new Float32Array(0);
  private stack: Int32Array = new Int32Array(1024);

  private grow(cells: number): void {
    if (cells <= this.capacity) return;
    const next = Math.max(64, cells, this.capacity * 2);
    const children: Int32Array = new Int32Array(next * 4);
    children.set(this.children);
    this.children = children;
    this.point = growInt(this.point, next);
    this.mass = growFloat(this.mass, next);
    this.sumX = growFloat(this.sumX, next);
    this.sumY = growFloat(this.sumY, next);
    this.minX = growFloat(this.minX, next);
    this.minY = growFloat(this.minY, next);
    this.half = growFloat(this.half, next);
    this.capacity = next;
  }

  private newCell(minX: number, minY: number, half: number): number {
    this.grow(this.count + 1);
    const c = this.count++;
    const base = c * 4;
    this.children[base] = -1;
    this.children[base + 1] = -1;
    this.children[base + 2] = -1;
    this.children[base + 3] = -1;
    this.point[c] = -1;
    this.mass[c] = 0;
    this.sumX[c] = 0;
    this.sumY[c] = 0;
    this.minX[c] = minX;
    this.minY[c] = minY;
    this.half[c] = half;
    return c;
  }

  /**
   * Build over `indices` bodies (defaults to `0..count-1` when no index list is given), so a
   * filtered subgraph can be simulated without compacting the position arrays.
   */
  build(x: Float32Array, y: Float32Array, count: number, indices?: Uint32Array): void {
    this.count = 0;
    if (count === 0) return;
    const at = (k: number) => (indices ? indices[k] : k);

    let lox = Infinity;
    let loy = Infinity;
    let hix = -Infinity;
    let hiy = -Infinity;
    for (let k = 0; k < count; k++) {
      const i = at(k);
      if (x[i] < lox) lox = x[i];
      if (x[i] > hix) hix = x[i];
      if (y[i] < loy) loy = y[i];
      if (y[i] > hiy) hiy = y[i];
    }
    const half = Math.max(hix - lox, hiy - loy, 1) * 0.5 + 1;
    const cx = (lox + hix) * 0.5;
    const cy = (loy + hiy) * 0.5;

    // Worst case is ~2 cells per body; grow up front to avoid repeated reallocation.
    this.grow(Math.max(64, count * 2));
    this.newCell(cx - half, cy - half, half);
    for (let k = 0; k < count; k++) {
      const i = at(k);
      this.insert(i, x[i], y[i], x, y);
    }
  }

  private insert(index: number, px: number, py: number, x: Float32Array, y: Float32Array): void {
    let cell = 0;
    for (let depth = 0; depth < 48; depth++) {
      this.mass[cell] += 1;
      this.sumX[cell] += px;
      this.sumY[cell] += py;

      const half = this.half[cell];
      const midX = this.minX[cell] + half;
      const midY = this.minY[cell] + half;
      const quadrant = (px >= midX ? 1 : 0) + (py >= midY ? 2 : 0);
      const slot = cell * 4 + quadrant;
      const child = this.children[slot];

      if (child === -1) {
        const childHalf = half * 0.5;
        const created = this.newCell(
          px >= midX ? midX : this.minX[cell],
          py >= midY ? midY : this.minY[cell],
          childHalf,
        );
        this.children[cell * 4 + quadrant] = created;
        this.point[created] = index;
        this.mass[created] = 1;
        this.sumX[created] = px;
        this.sumY[created] = py;
        return;
      }

      const resident = this.point[child];
      if (resident !== -1) {
        // Leaf occupied: push the resident down one level, then continue with the new body.
        this.point[child] = -1;
        this.mass[child] = 0;
        this.sumX[child] = 0;
        this.sumY[child] = 0;
        this.pushDown(child, resident, x[resident], y[resident]);
      }
      cell = child;
    }
    // Degenerate depth (coincident points): keep the mass at the deepest cell reached.
    this.mass[cell] += 1;
    this.sumX[cell] += px;
    this.sumY[cell] += py;
  }

  private pushDown(cell: number, index: number, px: number, py: number): void {
    this.mass[cell] += 1;
    this.sumX[cell] += px;
    this.sumY[cell] += py;
    const half = this.half[cell];
    const midX = this.minX[cell] + half;
    const midY = this.minY[cell] + half;
    const quadrant = (px >= midX ? 1 : 0) + (py >= midY ? 2 : 0);
    const created = this.newCell(
      px >= midX ? midX : this.minX[cell],
      py >= midY ? midY : this.minY[cell],
      half * 0.5,
    );
    this.children[cell * 4 + quadrant] = created;
    this.point[created] = index;
    this.mass[created] = 1;
    this.sumX[created] = px;
    this.sumY[created] = py;
  }

  /**
   * Accumulate repulsion from the whole tree onto every body.
   * `strength` is negative for repulsion. `theta2` is the squared Barnes–Hut opening angle.
   */
  applyRepulsion(
    x: Float32Array,
    y: Float32Array,
    vx: Float32Array,
    vy: Float32Array,
    count: number,
    strength: number,
    theta2: number,
    alpha: number,
    indices?: Uint32Array,
  ): void {
    if (this.count === 0) return;
    if (this.stack.length < this.count + 8) this.stack = new Int32Array(this.count + 8);
    const stack = this.stack;
    const k = strength * alpha;

    for (let slot = 0; slot < count; slot++) {
      const i = indices ? indices[slot] : slot;
      const px = x[i];
      const py = y[i];
      let ax = 0;
      let ay = 0;
      let top = 0;
      stack[top++] = 0;

      while (top > 0) {
        const cell = stack[--top];
        const mass = this.mass[cell];
        if (mass === 0) continue;

        const comX = this.sumX[cell] / mass;
        const comY = this.sumY[cell] / mass;
        let dx = comX - px;
        let dy = comY - py;
        let d2 = dx * dx + dy * dy;
        const width = this.half[cell] * 2;
        const leafIndex = this.point[cell];

        if (leafIndex !== -1) {
          if (leafIndex === i) continue;
          if (d2 === 0) {
            dx = jitter(i, leafIndex);
            dy = jitter(leafIndex, i);
            d2 = dx * dx + dy * dy;
          }
          const w = (k * mass) / d2;
          ax += dx * w;
          ay += dy * w;
          continue;
        }

        if (width * width < theta2 * d2) {
          if (d2 === 0) continue;
          const w = (k * mass) / d2;
          ax += dx * w;
          ay += dy * w;
          continue;
        }

        const base = cell * 4;
        for (let q = 0; q < 4; q++) {
          const child = this.children[base + q];
          if (child !== -1) stack[top++] = child;
        }
      }

      vx[i] += ax;
      vy[i] += ay;
    }
  }
}

function growInt(source: Int32Array, size: number): Int32Array {
  const next = new Int32Array(size);
  next.set(source);
  return next;
}

function growFloat(source: Float32Array, size: number): Float32Array {
  const next = new Float32Array(size);
  next.set(source);
  return next;
}

/** Deterministic tiny offset so coincident bodies still separate. */
function jitter(a: number, b: number): number {
  const h = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return (h - Math.floor(h) - 0.5) * 1e-3;
}
