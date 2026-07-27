import * as vscode from "vscode";
import type { Indexer } from "../graph/indexer.ts";
import type { GraphMode, HostMessage, ViewMessage } from "../shared/protocol.ts";
import { mergeSettings, type GraphSettings } from "../shared/settings.ts";
import { readConfig } from "../vault/scanner.ts";

const SETTINGS_KEY = "constellation.settings";
const POSITIONS_KEY = "constellation.positions";

/**
 * One webview panel per mode (global / local). Owns the message bus, the persisted settings and
 * positions, and the mapping from graph nodes back to files.
 */
export class GraphPanel {
  private static readonly open = new Map<GraphMode, GraphPanel>();

  private readonly disposables: vscode.Disposable[] = [];
  private readonly panel: vscode.WebviewPanel;
  private readonly context: vscode.ExtensionContext;
  private readonly indexer: Indexer;
  private readonly mode: GraphMode;
  private seedPath: string | undefined;
  private settings: GraphSettings;
  private ready = false;

  static show(
    context: vscode.ExtensionContext,
    indexer: Indexer,
    mode: GraphMode,
    seedUri?: vscode.Uri,
  ): GraphPanel {
    const existing = GraphPanel.open.get(mode);
    if (existing) {
      existing.panel.reveal(existing.panel.viewColumn ?? vscode.ViewColumn.Active);
      if (seedUri) existing.setSeed(indexer.relativePath(seedUri));
      return existing;
    }
    const panel = new GraphPanel(context, indexer, mode, seedUri);
    GraphPanel.open.set(mode, panel);
    return panel;
  }

  static refreshAll(): void {
    for (const panel of GraphPanel.open.values()) panel.sendGraph();
  }

  static notifyStatus(indexing: boolean, files: number): void {
    for (const panel of GraphPanel.open.values()) {
      panel.post({ type: "status", indexing, files });
    }
  }

  static notifyActive(uri: vscode.Uri | undefined): void {
    for (const panel of GraphPanel.open.values()) panel.updateActive(uri);
  }

  private constructor(
    context: vscode.ExtensionContext,
    indexer: Indexer,
    mode: GraphMode,
    seedUri: vscode.Uri | undefined,
  ) {
    this.context = context;
    this.indexer = indexer;
    this.mode = mode;
    this.seedPath = seedUri ? indexer.relativePath(seedUri) : undefined;
    this.settings = mergeSettings(context.workspaceState.get(`${SETTINGS_KEY}.${mode}`));

    this.panel = vscode.window.createWebviewPanel(
      "constellation.view",
      mode === "local" ? "Local Graph" : "Constellation",
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
      {
        enableScripts: true,
        retainContextWhenHidden: false,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "dist")],
      },
    );
    this.panel.webview.html = this.render();
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage(
      (message: ViewMessage) => void this.onMessage(message),
      null,
      this.disposables,
    );
  }

  private post(message: HostMessage): void {
    if (this.ready) void this.panel.webview.postMessage(message);
  }

  private setSeed(path: string | undefined): void {
    this.seedPath = path;
    this.post({
      type: "active",
      activePath: this.activePath(),
      seedPath: this.seedPath,
    });
  }

  private activePath(): string | undefined {
    const active = vscode.window.activeTextEditor?.document.uri;
    return active ? this.indexer.relativePath(active) : undefined;
  }

  private updateActive(uri: vscode.Uri | undefined): void {
    const config = readConfig();
    if (!config.followActiveFile || this.settings.locked) return;
    const path = uri ? this.indexer.relativePath(uri) : undefined;
    if (this.mode === "local" && path) this.seedPath = path;
    this.post({ type: "active", activePath: path, seedPath: this.seedPath });
  }

  sendGraph(): void {
    const config = readConfig();
    const stats = this.indexer.stats;
    this.post({
      type: "graph",
      payload: this.indexer.getPayload(),
      settings: this.settings,
      config: {
        maxNodes: config.maxNodes,
        labelCap: config.labelCap,
        persistPositions: config.persistPositions,
      },
      mode: this.mode,
      seedPath: this.seedPath ?? this.activePath(),
      activePath: this.activePath(),
      positions: config.persistPositions
        ? this.context.workspaceState.get<Record<string, [number, number]>>(POSITIONS_KEY)
        : undefined,
      stats: { files: stats.files, indexing: stats.indexing, durationMs: stats.durationMs },
    });
  }

  private async onMessage(message: ViewMessage): Promise<void> {
    switch (message.type) {
      case "ready":
        this.ready = true;
        this.sendGraph();
        break;
      case "open": {
        const uri = this.indexer.uriForPath(message.path);
        if (!uri) return;
        await vscode.window.showTextDocument(uri, {
          viewColumn: message.side ? vscode.ViewColumn.Beside : undefined,
          preview: !message.side,
          preserveFocus: false,
        });
        break;
      }
      case "create": {
        const uri = await this.createNote(message.label);
        if (uri) await vscode.window.showTextDocument(uri);
        break;
      }
      case "reveal": {
        const uri = this.indexer.uriForPath(message.path);
        if (uri) await vscode.commands.executeCommand("revealInExplorer", uri);
        break;
      }
      case "copyPath":
        await vscode.env.clipboard.writeText(message.path);
        break;
      case "localGraph": {
        const uri = this.indexer.uriForPath(message.path);
        GraphPanel.show(this.context, this.indexer, "local", uri);
        break;
      }
      case "settings":
        this.settings = mergeSettings(message.settings);
        void this.context.workspaceState.update(`${SETTINGS_KEY}.${this.mode}`, this.settings);
        break;
      case "positions":
        void this.context.workspaceState.update(POSITIONS_KEY, message.entries);
        break;
      case "error":
        void vscode.window.showErrorMessage(`Constellation: ${message.message}`);
        break;
    }
  }

  private async createNote(label: string): Promise<vscode.Uri | undefined> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) return undefined;
    const safe = label.replace(/[\\/:*?"<>|]/g, "-").trim() || "Untitled";
    const uri = vscode.Uri.joinPath(folder.uri, `${safe}.md`);
    try {
      await vscode.workspace.fs.stat(uri);
    } catch {
      await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(`# ${label}\n`));
    }
    return uri;
  }

  private render(): string {
    const webview = this.panel.webview;
    const nonce = randomNonce();
    const asset = (name: string): string =>
      webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, "dist", name)).toString();

    const csp = [
      `default-src 'none'`,
      `img-src ${webview.cspSource} data:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src 'nonce-${nonce}' blob:`,
      `worker-src blob:`,
      `connect-src ${webview.cspSource}`,
      `font-src ${webview.cspSource}`,
    ].join("; ");

    return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="${csp}" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <link rel="stylesheet" href="${asset("webview.css")}" />
    <title>Constellation</title>
  </head>
  <body data-worker="${asset("sim.worker.js")}">
    <canvas id="gl" aria-hidden="true"></canvas>
    <canvas id="labels" tabindex="0" role="application"
      aria-label="Knowledge graph. Use arrow keys to pan, plus and minus to zoom."></canvas>
    <div id="chrome">
      <div id="menu" role="menu"></div>
      <div id="hint">Indexing your notes…</div>
      <div id="status"></div>
    </div>
    <script nonce="${nonce}" src="${asset("webview.js")}"></script>
  </body>
</html>`;
  }

  private dispose(): void {
    GraphPanel.open.delete(this.mode);
    for (const disposable of this.disposables) disposable.dispose();
    this.panel.dispose();
  }
}

function randomNonce(): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let nonce = "";
  for (let i = 0; i < 32; i++) nonce += alphabet[Math.floor(Math.random() * alphabet.length)];
  return nonce;
}
