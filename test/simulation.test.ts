import assert from "node:assert/strict";
import { test } from "node:test";
import { Quadtree } from "../src/webview/quadtree.ts";
import { Simulation } from "../src/webview/simulation.ts";

test("quadtree repulsion pushes two nearby bodies apart along their axis", () => {
  const x = new Float32Array([-1, 1]);
  const y = new Float32Array([0, 0]);
  const vx = new Float32Array(2);
  const vy = new Float32Array(2);
  new Quadtree().build(x, y, 2);
  const tree = new Quadtree();
  tree.build(x, y, 2);
  tree.applyRepulsion(x, y, vx, vy, 2, -100, 0.81, 1);
  assert.ok(vx[0] < 0, "left body pushed left");
  assert.ok(vx[1] > 0, "right body pushed right");
  assert.equal(Math.abs(vy[0]) < 1e-6, true);
});

test("quadtree approximation stays close to the exact n-body result", () => {
  const n = 400;
  const x = new Float32Array(n);
  const y = new Float32Array(n);
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5) * 500;
  for (let i = 0; i < n; i++) {
    x[i] = rand();
    y[i] = rand();
  }

  const vx = new Float32Array(n);
  const vy = new Float32Array(n);
  const tree = new Quadtree();
  tree.build(x, y, n);
  tree.applyRepulsion(x, y, vx, vy, n, -100, 0.81, 1);

  const ex = new Float32Array(n);
  const ey = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const dx = x[j] - x[i];
      const dy = y[j] - y[i];
      const d2 = dx * dx + dy * dy || 1e-6;
      ex[i] += (dx * -100) / d2;
      ey[i] += (dy * -100) / d2;
    }
  }

  let error = 0;
  let magnitude = 0;
  for (let i = 0; i < n; i++) {
    error += Math.hypot(vx[i] - ex[i], vy[i] - ey[i]);
    magnitude += Math.hypot(ex[i], ey[i]);
  }
  assert.ok(error / magnitude < 0.15, `relative error ${(error / magnitude).toFixed(3)} too high`);
});

test("quadtree survives coincident points", () => {
  const n = 50;
  const x = new Float32Array(n);
  const y = new Float32Array(n);
  const vx = new Float32Array(n);
  const vy = new Float32Array(n);
  const tree = new Quadtree();
  tree.build(x, y, n);
  tree.applyRepulsion(x, y, vx, vy, n, -100, 0.81, 1);
  assert.ok(Number.isFinite(vx[0]));
});

test("simulation cools to a stop", () => {
  const sim = new Simulation(50, new Uint32Array([0, 1]), new Uint32Array([1, 2]));
  let ticks = 0;
  while (!sim.settled && ticks < 5000) {
    sim.step();
    ticks++;
  }
  assert.ok(sim.settled, "did not settle");
  assert.ok(ticks < 3000, `took ${ticks} ticks`);
});

test("linked nodes end up closer than unlinked ones", () => {
  const n = 12;
  // Two triangles: 0-1-2 and 6-7-8, everything else isolated.
  const src = new Uint32Array([0, 1, 2, 6, 7, 8]);
  const dst = new Uint32Array([1, 2, 0, 7, 8, 6]);
  const sim = new Simulation(n, src, dst);
  sim.setParams({ linkDistance: 40, linkForce: 1, repelForce: 0.4, centerForce: 0.3 });
  for (let i = 0; i < 600; i++) sim.step();

  const dist = (a: number, b: number) => Math.hypot(sim.x[a] - sim.x[b], sim.y[a] - sim.y[b]);
  assert.ok(dist(0, 1) < dist(0, 6), "clustered nodes should be closer than unrelated ones");
  assert.ok(Number.isFinite(sim.x[0]) && Number.isFinite(sim.y[0]));
});

test("pinned nodes do not move", () => {
  const sim = new Simulation(20, new Uint32Array([0]), new Uint32Array([1]));
  sim.pin(3, 123, -45);
  for (let i = 0; i < 100; i++) sim.step();
  assert.equal(sim.x[3], 123);
  assert.equal(sim.y[3], -45);
});

test("writePositions interleaves coordinates", () => {
  const sim = new Simulation(3, new Uint32Array(0), new Uint32Array(0));
  const out = new Float32Array(6);
  sim.writePositions(out);
  assert.equal(out[0], sim.x[0]);
  assert.equal(out[3], sim.y[1]);
});

test("nodes supplied without a position are still seeded apart", () => {
  // Regression: the webview always sends a full position buffer, so unknown nodes arrive as (0, 0).
  // Skipping the seed left every node stacked on the origin and the view looked empty.
  const n = 50;
  const sim = new Simulation(
    n,
    new Uint32Array([0]),
    new Uint32Array([1]),
    new Float32Array(n * 2),
  );
  let coincident = 0;
  for (let i = 1; i < n; i++) {
    if (sim.x[i] === sim.x[0] && sim.y[i] === sim.y[0]) coincident++;
  }
  assert.equal(coincident, 0, "all nodes started at the same point");
});

test("supplied positions are preserved", () => {
  const positions = new Float32Array([10, -20, 30, -40]);
  const sim = new Simulation(2, new Uint32Array(0), new Uint32Array(0), positions);
  assert.equal(sim.x[0], 10);
  assert.equal(sim.y[1], -40);
});

test("setSubgraph simulates only the active nodes", () => {
  const n = 20;
  const sim = new Simulation(n, new Uint32Array([0, 1]), new Uint32Array([1, 2]));
  sim.setSubgraph(new Uint32Array([0, 1, 2]), new Uint32Array([0, 1]), new Uint32Array([1, 2]));
  assert.equal(sim.size, 3);

  const frozen = { x: sim.x[9], y: sim.y[9] };
  for (let i = 0; i < 200; i++) sim.step();

  assert.equal(sim.x[9], frozen.x, "inactive node moved");
  assert.equal(sim.y[9], frozen.y, "inactive node moved");
  const spread = Math.hypot(sim.x[0] - sim.x[2], sim.y[0] - sim.y[2]);
  assert.ok(spread > 1, `active nodes did not lay out (spread ${spread})`);
});

test("a local-graph sized subgraph settles and stays finite", () => {
  const sim = new Simulation(500, new Uint32Array([0, 1, 2]), new Uint32Array([1, 2, 3]));
  sim.setSubgraph(
    new Uint32Array([0, 1, 2, 3]),
    new Uint32Array([0, 1, 2]),
    new Uint32Array([1, 2, 3]),
  );
  let ticks = 0;
  while (!sim.settled && ticks < 5000) {
    sim.step();
    ticks++;
  }
  assert.ok(sim.settled, "subgraph never settled");
  for (const i of [0, 1, 2, 3]) {
    assert.ok(Number.isFinite(sim.x[i]) && Number.isFinite(sim.y[i]));
  }
});
