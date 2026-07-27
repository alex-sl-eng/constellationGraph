import type { SimRequest, SimResponse } from "../shared/protocol.ts";
import { Simulation } from "./simulation.ts";

/**
 * Runs the force layout off the webview's main thread.
 *
 * Two position buffers ping-pong between worker and main thread by transfer, so no frame ever
 * copies or allocates: the worker only publishes a tick when it is holding a spare buffer.
 */

let sim: Simulation | undefined;
let spare: Float32Array | null = null;
let running = false;
let timer: ReturnType<typeof setTimeout> | undefined;

const TARGET_FRAME_MS = 16;

function publish(): void {
  if (!sim || !spare) return;
  sim.writePositions(spare);
  const buffer = spare;
  spare = null;
  const message: SimResponse = { type: "tick", positions: buffer, alpha: sim.alpha };
  (self as unknown as Worker).postMessage(message, [buffer.buffer]);
}

function loop(): void {
  timer = undefined;
  if (!sim || !running) return;

  const started = performance.now();
  // Batch several ticks per frame on small graphs; large graphs get one tick per frame.
  const budget = sim.size > 8000 ? 1 : sim.size > 2000 ? 2 : 3;
  for (let i = 0; i < budget && !sim.settled; i++) sim.step();
  publish();

  if (sim.settled) {
    running = false;
    return;
  }
  const elapsed = performance.now() - started;
  timer = setTimeout(loop, Math.max(0, TARGET_FRAME_MS - elapsed));
}

function schedule(): void {
  if (!running || timer !== undefined) return;
  timer = setTimeout(loop, 0);
}

self.onmessage = (event: MessageEvent<SimRequest>) => {
  const message = event.data;
  switch (message.type) {
    case "init": {
      sim = new Simulation(message.n, message.edgeSrc, message.edgeDst, message.positions);
      sim.setParams(message.params);
      spare = new Float32Array(message.n * 2);
      running = true;
      sim.reheat(1);
      schedule();
      break;
    }
    case "params":
      sim?.setParams(message.params);
      sim?.reheat(0.5);
      running = true;
      schedule();
      break;
    case "subgraph":
      sim?.setSubgraph(message.active, message.edgeSrc, message.edgeDst);
      sim?.reheat(0.6);
      running = !!sim;
      schedule();
      break;
    case "pin":
      sim?.pin(message.index, message.x, message.y);
      sim?.reheat(0.35);
      running = true;
      schedule();
      break;
    case "unpin":
      sim?.unpin(message.index);
      break;
    case "reheat":
      sim?.reheat(message.alpha ?? 0.6);
      running = true;
      schedule();
      break;
    case "run":
      running = message.running && !!sim;
      if (running) schedule();
      break;
    case "recycle":
      spare = message.positions;
      if (!running && sim) publish();
      break;
  }
};
