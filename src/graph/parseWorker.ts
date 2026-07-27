import { readFileSync, statSync } from "node:fs";
import { parentPort } from "node:worker_threads";
import { parseMarkdown } from "./parser.ts";
import type { ParsedFile } from "./types.ts";

export interface ParseJob {
  id: number;
  rel: string;
  fsPath: string;
  maxBytes: number;
  /** If the file still has this mtime/size, the cached parse is reused and no read happens. */
  knownMtime?: number;
  knownSize?: number;
}

export type ParseResponse =
  | { type: "done"; id: number; parsed: ParsedFile }
  | { type: "unchanged"; id: number }
  | { type: "skip"; id: number; reason: string };

/**
 * Reads and parses one file per message. Stat, read and parse all happen here, so neither I/O nor
 * parsing ever touches the extension host's main thread.
 */
export function runJob(job: ParseJob): ParseResponse {
  try {
    const stat = statSync(job.fsPath);
    if (
      job.knownMtime !== undefined &&
      stat.mtimeMs === job.knownMtime &&
      stat.size === job.knownSize
    ) {
      return { type: "unchanged", id: job.id };
    }
    if (stat.size > job.maxBytes) return { type: "skip", id: job.id, reason: "too large" };
    const text = readFileSync(job.fsPath, "utf8");
    return {
      type: "done",
      id: job.id,
      parsed: parseMarkdown({
        path: job.rel,
        text,
        mtime: stat.mtimeMs,
        ctime: stat.birthtimeMs || stat.ctimeMs,
        size: stat.size,
      }),
    };
  } catch (error) {
    return { type: "skip", id: job.id, reason: String((error as Error)?.message ?? error) };
  }
}

parentPort?.on("message", (job: ParseJob) => {
  parentPort!.postMessage(runJob(job));
});
