import { DEFAULT_PARAMS, type SimParams } from "../webview/simulation.ts";

export interface GroupRule {
  query: string;
  color: string;
}

export interface GraphSettings {
  filters: {
    search: string;
    showTags: boolean;
    showAttachments: boolean;
    existingOnly: boolean;
    showOrphans: boolean;
    depth: number;
  };
  display: {
    arrows: boolean;
    textFadeThreshold: number;
    nodeSize: number;
    linkThickness: number;
  };
  forces: SimParams;
  groups: GroupRule[];
  /** Local graph follows the active editor unless the user locks the view. */
  locked: boolean;
}

export const DEFAULT_SETTINGS: GraphSettings = {
  filters: {
    search: "",
    showTags: false,
    showAttachments: false,
    existingOnly: false,
    showOrphans: true,
    depth: 1,
  },
  display: {
    arrows: false,
    textFadeThreshold: 0.55,
    nodeSize: 1,
    linkThickness: 1,
  },
  forces: { ...DEFAULT_PARAMS },
  groups: [],
  locked: false,
};

/** Merge persisted settings over the defaults, tolerating older/partial shapes. */
export function mergeSettings(stored: unknown): GraphSettings {
  const s = (stored ?? {}) as Partial<GraphSettings>;
  return {
    filters: { ...DEFAULT_SETTINGS.filters, ...(s.filters ?? {}) },
    display: { ...DEFAULT_SETTINGS.display, ...(s.display ?? {}) },
    forces: { ...DEFAULT_SETTINGS.forces, ...(s.forces ?? {}) },
    groups: Array.isArray(s.groups) ? s.groups.filter((g) => g && typeof g.query === "string") : [],
    locked: Boolean(s.locked),
  };
}
