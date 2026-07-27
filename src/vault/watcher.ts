import * as vscode from "vscode";
import { toBracePattern, type GraphConfig } from "./scanner.ts";

export interface VaultChange {
  changed: string[];
  deleted: string[];
}

/**
 * Watches note files and emits coalesced change batches. Rename shows up as a delete plus a create,
 * which the indexer handles as two ordinary updates.
 */
export class VaultWatcher implements vscode.Disposable {
  private readonly watcher: vscode.FileSystemWatcher;
  private readonly changed = new Set<string>();
  private readonly deleted = new Set<string>();
  private timer: NodeJS.Timeout | undefined;

  constructor(
    config: GraphConfig,
    private readonly onBatch: (change: VaultChange) => void,
    private readonly delayMs = 250,
  ) {
    const pattern = toBracePattern(config.include) ?? "**/*.md";
    this.watcher = vscode.workspace.createFileSystemWatcher(pattern);
    this.watcher.onDidCreate((uri) => this.mark(uri, false));
    this.watcher.onDidChange((uri) => this.mark(uri, false));
    this.watcher.onDidDelete((uri) => this.mark(uri, true));
  }

  private mark(uri: vscode.Uri, removed: boolean): void {
    const key = uri.toString();
    if (removed) {
      this.changed.delete(key);
      this.deleted.add(key);
    } else {
      this.deleted.delete(key);
      this.changed.add(key);
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), this.delayMs);
  }

  private flush(): void {
    this.timer = undefined;
    if (this.changed.size === 0 && this.deleted.size === 0) return;
    const batch = { changed: [...this.changed], deleted: [...this.deleted] };
    this.changed.clear();
    this.deleted.clear();
    this.onBatch(batch);
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.watcher.dispose();
  }
}
