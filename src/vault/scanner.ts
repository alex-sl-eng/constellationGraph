import * as vscode from "vscode";

export interface DiscoveredFile {
  /** Vault-relative POSIX path, prefixed with the folder name in multi-root workspaces. */
  rel: string;
  uri: vscode.Uri;
}

export interface GraphConfig {
  include: string[];
  exclude: string[];
  maxFileSizeKb: number;
  maxNodes: number;
  labelCap: number;
  followActiveFile: boolean;
  persistPositions: boolean;
}

export function readConfig(): GraphConfig {
  const c = vscode.workspace.getConfiguration("constellation");
  return {
    include: c.get<string[]>("include", ["**/*.md"]),
    exclude: c.get<string[]>("exclude", []),
    maxFileSizeKb: c.get<number>("maxFileSizeKb", 2048),
    maxNodes: c.get<number>("maxNodes", 20000),
    labelCap: c.get<number>("labelCap", 250),
    followActiveFile: c.get<boolean>("followActiveFile", true),
    persistPositions: c.get<boolean>("persistPositions", true),
  };
}

export function toBracePattern(globs: readonly string[]): string | undefined {
  const unique = [...new Set(globs.filter(Boolean))];
  if (unique.length === 0) return undefined;
  return unique.length === 1 ? unique[0] : `{${unique.join(",")}}`;
}

/** Excludes from the extension setting plus the user's enabled `files.exclude`/`search.exclude`. */
export function effectiveExcludes(config: GraphConfig): string[] {
  const out = [...config.exclude];
  for (const section of ["files.exclude", "search.exclude"]) {
    const patterns =
      vscode.workspace.getConfiguration().get<Record<string, boolean>>(section) ?? {};
    for (const [pattern, enabled] of Object.entries(patterns)) {
      if (enabled) out.push(pattern);
    }
  }
  return out;
}

export function relativePathOf(uri: vscode.Uri): string {
  const multiRoot = (vscode.workspace.workspaceFolders?.length ?? 0) > 1;
  return vscode.workspace.asRelativePath(uri, multiRoot).split("\\").join("/");
}

export async function discoverNotes(config: GraphConfig): Promise<DiscoveredFile[]> {
  const include = toBracePattern(config.include) ?? "**/*.md";
  const exclude = toBracePattern(effectiveExcludes(config));
  const uris = await vscode.workspace.findFiles(include, exclude);
  return uris.map((uri) => ({ rel: relativePathOf(uri), uri }));
}
