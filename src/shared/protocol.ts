import type { GraphPayload } from "../graph/types.ts";
import type { GraphSettings } from "./settings.ts";
import type { SimParams } from "../webview/simulation.ts";

export interface ViewConfig {
  maxNodes: number;
  labelCap: number;
  persistPositions: boolean;
}

export type GraphMode = "global" | "local";

export type HostMessage =
  | {
      type: "graph";
      payload: GraphPayload;
      settings: GraphSettings;
      config: ViewConfig;
      mode: GraphMode;
      seedPath: string | undefined;
      activePath: string | undefined;
      positions: Record<string, [number, number]> | undefined;
      stats: { files: number; indexing: boolean; durationMs: number };
    }
  | { type: "active"; activePath: string | undefined; seedPath: string | undefined }
  | { type: "settings"; settings: GraphSettings }
  | { type: "status"; indexing: boolean; files: number };

export type ViewMessage =
  | { type: "ready" }
  | { type: "open"; path: string; side: boolean }
  | { type: "create"; label: string }
  | { type: "reveal"; path: string }
  | { type: "copyPath"; path: string }
  | { type: "localGraph"; path: string }
  | { type: "settings"; settings: GraphSettings }
  | { type: "positions"; entries: Record<string, [number, number]> }
  | { type: "error"; message: string };

export type SimRequest =
  | {
      type: "init";
      n: number;
      edgeSrc: Uint32Array;
      edgeDst: Uint32Array;
      positions: Float32Array;
      params: SimParams;
    }
  | { type: "params"; params: Partial<SimParams> }
  | {
      /** Restrict the layout to the currently visible nodes and edges. */
      type: "subgraph";
      active: Uint32Array;
      edgeSrc: Uint32Array;
      edgeDst: Uint32Array;
    }
  | { type: "pin"; index: number; x: number; y: number }
  | { type: "unpin"; index: number }
  | { type: "reheat"; alpha?: number }
  | { type: "run"; running: boolean }
  | { type: "recycle"; positions: Float32Array };

export type SimResponse = { type: "tick"; positions: Float32Array; alpha: number };
