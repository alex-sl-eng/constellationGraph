import * as vscode from "vscode";
import { ParsePool } from "./parsePool.ts";
import { buildGraph } from "./resolver.ts";
import { serializeGraph } from "./serialize.ts";
import type { GraphModel, GraphPayload, ParsedFile } from "./types.ts";
import { discoverNotes, readConfig, relativePathOf, type GraphConfig } from "../vault/scanner.ts";
import { VaultWatcher, type VaultChange } from "../vault/watcher.ts";

const CACHE_FILE = "index-cache.json";
const CACHE_VERSION = 1;

export interface IndexStats {
  files: number;
  nodes: number;
  edges: number;
  indexing: boolean;
  durationMs: number;
}

/**
 * Owns the parsed-file store, the derived graph and the incremental update loop.
 *
 * Parsing is delegated to a worker pool; resolution and serialisation are fast typed-array passes
 * that run on demand and are memoised until the store changes.
 */
export class Indexer implements vscode.Disposable {
  private readonly parsed = new Map<string, ParsedFile>();
  private readonly uris = new Map<string, vscode.Uri>();
  private readonly relByUri = new Map<string, string>();
  private readonly updated = new vscode.EventEmitter<IndexStats>();
  private readonly pool: ParsePool;
  private watcher: VaultWatcher | undefined;
  private model: GraphModel | undefined;
  private payload: GraphPayload | undefined;
  private saveTimer: NodeJS.Timeout | undefined;
  private indexing = false;
  private lastDurationMs = 0;
  private generation = 0;

  readonly onDidUpdate = this.updated.event;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.pool = new ParsePool(
      vscode.Uri.joinPath(context.extensionUri, "dist", "parseWorker.js").fsPath,
    );
  }

  get stats(): IndexStats {
    const model = this.model;
    return {
      files: this.parsed.size,
      nodes: model?.nodes.length ?? 0,
      edges: model?.edges.length ?? 0,
      indexing: this.indexing,
      durationMs: this.lastDurationMs,
    };
  }

  getPayload(): GraphPayload {
    if (!this.payload) {
      this.model = buildGraph([...this.parsed.values()]);
      this.payload = serializeGraph(this.model);
    }
    return this.payload;
  }

  uriForPath(rel: string | undefined): vscode.Uri | undefined {
    if (!rel) return undefined;
    const known = this.uris.get(rel);
    if (known) return known;
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) return undefined;
    if (folders.length > 1) {
      const slash = rel.indexOf("/");
      const name = slash === -1 ? rel : rel.slice(0, slash);
      const folder = folders.find((f) => f.name === name);
      if (folder) return vscode.Uri.joinPath(folder.uri, rel.slice(slash + 1));
    }
    return vscode.Uri.joinPath(folders[0].uri, rel);
  }

  /** Relative path of the given document, or undefined if it is outside the indexed vault. */
  relativePath(uri: vscode.Uri): string {
    return this.relByUri.get(uri.toString()) ?? relativePathOf(uri);
  }

  async start(): Promise<void> {
    await this.loadCache();
    await this.rebuild();
    const config = readConfig();
    this.watcher = new VaultWatcher(config, (change) => void this.applyChange(change, config));
  }

  async rebuild(force = false): Promise<void> {
    const config = readConfig();
    const started = Date.now();
    const generation = ++this.generation;
    this.indexing = true;
    this.updated.fire(this.stats);

    const files = await discoverNotes(config);
    const maxBytes = config.maxFileSizeKb * 1024;
    const previous = new Map(this.parsed);

    this.uris.clear();
    this.relByUri.clear();
    for (const file of files) {
      this.uris.set(file.rel, file.uri);
      this.relByUri.set(file.uri.toString(), file.rel);
    }

    const results = await Promise.all(
      files.map(async (file) => {
        const cached = force ? undefined : previous.get(file.rel);
        const result = await this.pool.parse({
          rel: file.rel,
          fsPath: file.uri.fsPath,
          maxBytes,
          knownMtime: cached?.mtime,
          knownSize: cached?.size,
        });
        if (result === "unchanged") return cached;
        if (result === null) return undefined;
        return result;
      }),
    );

    if (generation !== this.generation) return; // superseded by a newer rebuild

    this.parsed.clear();
    for (const parsed of results) {
      if (parsed) this.parsed.set(parsed.path, parsed);
    }

    this.indexing = false;
    this.lastDurationMs = Date.now() - started;
    this.invalidate();
    this.scheduleCacheSave();
  }

  private async applyChange(change: VaultChange, config: GraphConfig): Promise<void> {
    let dirty = false;

    for (const key of change.deleted) {
      const rel = this.relByUri.get(key);
      if (rel === undefined) continue;
      this.relByUri.delete(key);
      this.uris.delete(rel);
      dirty = this.parsed.delete(rel) || dirty;
    }

    const maxBytes = config.maxFileSizeKb * 1024;
    await Promise.all(
      change.changed.map(async (key) => {
        const uri = vscode.Uri.parse(key);
        const rel = this.relByUri.get(key) ?? relativePathOf(uri);
        const result = await this.pool.parse({ rel, fsPath: uri.fsPath, maxBytes });
        if (result === null || result === "unchanged") return;
        this.uris.set(rel, uri);
        this.relByUri.set(key, rel);
        this.parsed.set(rel, result);
        dirty = true;
      }),
    );

    if (!dirty) return;
    this.invalidate();
    this.scheduleCacheSave();
  }

  private invalidate(): void {
    this.model = undefined;
    this.payload = undefined;
    this.updated.fire(this.stats);
  }

  private cacheUri(): vscode.Uri | undefined {
    const base = this.context.storageUri;
    return base ? vscode.Uri.joinPath(base, CACHE_FILE) : undefined;
  }

  private async loadCache(): Promise<void> {
    const uri = this.cacheUri();
    if (!uri) return;
    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      const data = JSON.parse(new TextDecoder().decode(bytes)) as {
        version: number;
        files: ParsedFile[];
      };
      if (data.version !== CACHE_VERSION) return;
      for (const file of data.files) this.parsed.set(file.path, file);
    } catch {
      // No cache yet, or unreadable: a full parse will rebuild it.
    }
  }

  private scheduleCacheSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.saveCache(), 2000);
  }

  private async saveCache(): Promise<void> {
    this.saveTimer = undefined;
    const uri = this.cacheUri();
    const base = this.context.storageUri;
    if (!uri || !base) return;
    try {
      await vscode.workspace.fs.createDirectory(base);
      const body = JSON.stringify({ version: CACHE_VERSION, files: [...this.parsed.values()] });
      await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(body));
    } catch {
      // Cache is an optimisation; failures are not user-visible.
    }
  }

  dispose(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    void this.saveCache();
    this.watcher?.dispose();
    this.pool.dispose();
    this.updated.dispose();
  }
}
