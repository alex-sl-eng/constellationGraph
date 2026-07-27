import * as vscode from "vscode";
import { Indexer } from "./graph/indexer.ts";
import { GraphPanel } from "./view/graphPanel.ts";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const indexer = new Indexer(context);
  context.subscriptions.push(indexer);

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 50);
  status.command = "constellation.showGraph";
  status.tooltip = "Show the Constellation graph";
  context.subscriptions.push(status);

  const paint = () => {
    const stats = indexer.stats;
    status.text = stats.indexing
      ? "$(sync~spin) Constellation: indexing…"
      : `$(type-hierarchy) Constellation: ${stats.files.toLocaleString()} notes`;
    status.show();
    GraphPanel.notifyStatus(stats.indexing, stats.files);
    if (!stats.indexing) GraphPanel.refreshAll();
  };

  context.subscriptions.push(indexer.onDidUpdate(paint));
  paint();

  context.subscriptions.push(
    vscode.commands.registerCommand("constellation.showGraph", () => {
      GraphPanel.show(context, indexer, "global");
    }),
    vscode.commands.registerCommand("constellation.showLocalGraph", (uri?: vscode.Uri) => {
      const seed = uri ?? vscode.window.activeTextEditor?.document.uri;
      GraphPanel.show(context, indexer, "local", seed);
    }),
    vscode.commands.registerCommand("constellation.rebuildIndex", async () => {
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: "Rebuilding the Constellation index" },
        () => indexer.rebuild(true),
      );
    }),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      GraphPanel.notifyActive(editor?.document.uri);
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("constellation")) void indexer.rebuild(true);
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => void indexer.rebuild(true)),
  );

  await indexer.start();
}

export function deactivate(): void {
  // Disposables registered on the context handle teardown.
}
