/**
 * Uniform grid over the visible nodes, rebuilt from live positions in O(n) with two counting
 * passes. Pointer queries touch only the 3×3 cell neighbourhood, so hover stays constant-time
 * regardless of graph size.
 */
export class SpatialGrid {
  private cols = 1;
  private rows = 1;
  private cellSize = 1;
  private minX = 0;
  private minY = 0;
  private offsets: Uint32Array = new Uint32Array(2);
  private items: Uint32Array = new Uint32Array(0);
  private count = 0;

  build(positions: Float32Array, nodes: Uint32Array): void {
    this.count = nodes.length;
    if (this.count === 0) return;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let k = 0; k < nodes.length; k++) {
      const i = nodes[k];
      const x = positions[i * 2];
      const y = positions[i * 2 + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }

    const targetCells = Math.max(1, Math.min(nodes.length, 1 << 20));
    const area = Math.max(1, (maxX - minX) * (maxY - minY));
    this.cellSize = Math.max(1, Math.sqrt(area / targetCells));
    this.cols = Math.max(1, Math.ceil((maxX - minX) / this.cellSize) + 1);
    this.rows = Math.max(1, Math.ceil((maxY - minY) / this.cellSize) + 1);
    this.minX = minX;
    this.minY = minY;

    const cells = this.cols * this.rows;
    if (this.offsets.length < cells + 1) this.offsets = new Uint32Array(cells + 1);
    else this.offsets.fill(0, 0, cells + 1);
    if (this.items.length < nodes.length) this.items = new Uint32Array(nodes.length);

    for (let k = 0; k < nodes.length; k++) {
      this.offsets[this.cellOf(positions, nodes[k]) + 1]++;
    }
    for (let c = 0; c < cells; c++) this.offsets[c + 1] += this.offsets[c];

    const cursor = this.offsets.slice(0, cells);
    for (let k = 0; k < nodes.length; k++) {
      const i = nodes[k];
      this.items[cursor[this.cellOf(positions, i)]++] = i;
    }
  }

  private cellOf(positions: Float32Array, i: number): number {
    const cx = Math.min(
      this.cols - 1,
      Math.max(0, Math.floor((positions[i * 2] - this.minX) / this.cellSize)),
    );
    const cy = Math.min(
      this.rows - 1,
      Math.max(0, Math.floor((positions[i * 2 + 1] - this.minY) / this.cellSize)),
    );
    return cy * this.cols + cx;
  }

  /** Nearest node within `maxDistance` world units, or -1. */
  nearest(positions: Float32Array, x: number, y: number, maxDistance: number): number {
    if (this.count === 0) return -1;
    const span = Math.max(1, Math.ceil(maxDistance / this.cellSize));
    const cx = Math.floor((x - this.minX) / this.cellSize);
    const cy = Math.floor((y - this.minY) / this.cellSize);
    let best = -1;
    let bestD2 = maxDistance * maxDistance;

    for (let gy = cy - span; gy <= cy + span; gy++) {
      if (gy < 0 || gy >= this.rows) continue;
      for (let gx = cx - span; gx <= cx + span; gx++) {
        if (gx < 0 || gx >= this.cols) continue;
        const cell = gy * this.cols + gx;
        for (let k = this.offsets[cell]; k < this.offsets[cell + 1]; k++) {
          const i = this.items[k];
          const dx = positions[i * 2] - x;
          const dy = positions[i * 2 + 1] - y;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestD2) {
            bestD2 = d2;
            best = i;
          }
        }
      }
    }
    return best;
  }
}
