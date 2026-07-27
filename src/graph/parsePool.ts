import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import type { ParseJob, ParseResponse } from "./parseWorker.ts";
import type { ParsedFile } from "./types.ts";

interface Pending {
  job: ParseJob;
  resolve: (result: ParseResult) => void;
}

/** `unchanged` means the cached parse is still valid; `null` means the file was skipped. */
export type ParseResult = ParsedFile | "unchanged" | null;

/**
 * Fixed-size `worker_threads` pool. Workers are created on first use and reused for the lifetime of
 * the extension, so incremental re-parses pay no startup cost.
 */
export class ParsePool {
  private readonly workers: Worker[] = [];
  private readonly idle: Worker[] = [];
  private readonly queue: Pending[] = [];
  private readonly inFlight = new Map<Worker, Pending>();
  private readonly byId = new Map<number, Pending>();
  private nextId = 1;
  private disposed = false;

  constructor(
    private readonly workerPath: string,
    private readonly size = Math.max(1, Math.min(4, availableParallelism() - 1)),
  ) {}

  parse(job: Omit<ParseJob, "id">): Promise<ParseResult> {
    if (this.disposed) return Promise.resolve(null);
    return new Promise((resolve) => {
      const pending: Pending = { job: { ...job, id: this.nextId++ }, resolve };
      this.byId.set(pending.job.id, pending);
      this.queue.push(pending);
      this.pump();
    });
  }

  private pump(): void {
    while (this.queue.length > 0) {
      const worker = this.acquire();
      if (!worker) return;
      const pending = this.queue.shift()!;
      this.inFlight.set(worker, pending);
      worker.postMessage(pending.job);
    }
  }

  private acquire(): Worker | undefined {
    const free = this.idle.pop();
    if (free) return free;
    if (this.workers.length >= this.size) return undefined;
    return this.spawn();
  }

  private spawn(): Worker {
    const worker = new Worker(this.workerPath);
    this.workers.push(worker);
    worker.on("message", (response: ParseResponse) => {
      this.inFlight.delete(worker);
      this.idle.push(worker);
      const pending = this.byId.get(response.id);
      this.byId.delete(response.id);
      pending?.resolve(
        response.type === "done"
          ? response.parsed
          : response.type === "unchanged"
            ? "unchanged"
            : null,
      );
      this.pump();
    });
    worker.on("error", () => this.recycle(worker));
    worker.on("exit", () => this.recycle(worker));
    worker.unref();
    return worker;
  }

  /** A crashed worker must not strand its job: fail it and replace the worker. */
  private recycle(worker: Worker): void {
    const pending = this.inFlight.get(worker);
    this.inFlight.delete(worker);
    if (pending) {
      this.byId.delete(pending.job.id);
      pending.resolve(null);
    }
    const at = this.workers.indexOf(worker);
    if (at !== -1) this.workers.splice(at, 1);
    const idleAt = this.idle.indexOf(worker);
    if (idleAt !== -1) this.idle.splice(idleAt, 1);
    if (!this.disposed) this.pump();
  }

  dispose(): void {
    this.disposed = true;
    for (const pending of this.queue) pending.resolve(null);
    this.queue.length = 0;
    for (const worker of [...this.workers]) void worker.terminate();
    this.workers.length = 0;
    this.idle.length = 0;
  }
}
