import { promises as fs } from "node:fs";
import path from "node:path";

/**
 * Minimal in-process stand-in for the `vscode` module: enough surface to drive the real bundled
 * extension (indexer, worker pool, webview panel) from a Node test.
 */

export class Uri {
  scheme = "file";
  fsPath: string;
  constructor(fsPath: string) {
    this.fsPath = fsPath;
  }
  static file(p: string): Uri {
    return new Uri(p);
  }
  static parse(value: string): Uri {
    return new Uri(value.startsWith("file://") ? decodeURIComponent(value.slice(7)) : value);
  }
  static joinPath(base: Uri, ...parts: string[]): Uri {
    return new Uri(path.join(base.fsPath, ...parts));
  }
  get path(): string {
    return this.fsPath;
  }
  toString(): string {
    return `file://${this.fsPath}`;
  }
}

export class EventEmitter<T> {
  private handlers: ((value: T) => void)[] = [];
  event = (handler: (value: T) => void) => {
    this.handlers.push(handler);
    return { dispose: () => (this.handlers = this.handlers.filter((h) => h !== handler)) };
  };
  fire(value: T): void {
    for (const handler of [...this.handlers]) handler(value);
  }
  dispose(): void {
    this.handlers = [];
  }
}

class Memento {
  private store = new Map<string, unknown>();
  get<T>(key: string, fallback?: T): T | undefined {
    return (this.store.get(key) as T) ?? fallback;
  }
  update(key: string, value: unknown): Promise<void> {
    this.store.set(key, value);
    return Promise.resolve();
  }
}

export interface FakeWebviewPanel {
  html: string;
  posted: unknown[];
  receive(message: unknown): void;
  disposeHandlers: (() => void)[];
}

export function createMock(workspaceRoot: string, storageRoot: string) {
  const watchers: { emit: (kind: "create" | "change" | "delete", uri: Uri) => void }[] = [];
  const panels: FakeWebviewPanel[] = [];
  const commands = new Map<string, (...args: unknown[]) => unknown>();
  const workspaceState = new Memento();
  const configuration: Record<string, unknown> = {};

  const walk = async (dir: string, out: string[] = []): Promise<string[]> => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full, out);
      else out.push(full);
    }
    return out;
  };

  const vscode = {
    Uri,
    EventEmitter,
    Disposable: class {
      callback: () => void;
      constructor(callback: () => void) {
        this.callback = callback;
      }
      dispose(): void {
        this.callback();
      }
    },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ViewColumn: { Active: -1, Beside: -2 },
    ProgressLocation: { Window: 10, Notification: 15 },
    env: { clipboard: { writeText: async () => {} } },
    commands: {
      registerCommand(name: string, handler: (...args: unknown[]) => unknown) {
        commands.set(name, handler);
        return { dispose: () => commands.delete(name) };
      },
      executeCommand: async () => undefined,
    },
    window: {
      activeTextEditor: undefined as unknown,
      createStatusBarItem: () => ({
        text: "",
        tooltip: "",
        command: "",
        show() {},
        hide() {},
        dispose() {},
      }),
      createWebviewPanel: (_type: string, _title: string, _column: unknown, _options: unknown) => {
        const receivers: ((message: unknown) => void)[] = [];
        const panel: FakeWebviewPanel & Record<string, unknown> = {
          html: "",
          posted: [],
          disposeHandlers: [],
          receive(message: unknown) {
            for (const handler of receivers) handler(message);
          },
          viewColumn: -1,
          reveal() {},
          dispose() {
            for (const handler of panel.disposeHandlers) handler();
          },
          onDidDispose(handler: () => void) {
            panel.disposeHandlers.push(handler);
            return { dispose() {} };
          },
          webview: {
            cspSource: "vscode-webview://test",
            asWebviewUri: (uri: Uri) => ({ toString: () => `vscode-webview://test${uri.fsPath}` }),
            onDidReceiveMessage(handler: (message: unknown) => void) {
              receivers.push(handler);
              return { dispose() {} };
            },
            postMessage(message: unknown) {
              panel.posted.push(message);
              return Promise.resolve(true);
            },
            set html(value: string) {
              panel.html = value;
            },
          },
        };
        Object.defineProperty(panel, "html", {
          get: () => (panel as unknown as { _html: string })._html ?? "",
          set: (value: string) => {
            (panel as unknown as { _html: string })._html = value;
          },
        });
        panels.push(panel);
        return panel;
      },
      showTextDocument: async () => undefined,
      showErrorMessage: async () => undefined,
      onDidChangeActiveTextEditor: () => ({ dispose() {} }),
      withProgress: async (_options: unknown, task: () => Promise<unknown>) => task(),
    },
    workspace: {
      workspaceFolders: [
        { uri: Uri.file(workspaceRoot), name: path.basename(workspaceRoot), index: 0 },
      ],
      getConfiguration: (section?: string) => ({
        get: <T>(key: string, fallback: T): T => {
          const full = section ? `${section}.${key}` : key;
          return (configuration[full] as T) ?? fallback;
        },
      }),
      asRelativePath: (uri: Uri) =>
        path.relative(workspaceRoot, uri.fsPath).split(path.sep).join("/"),
      findFiles: async (include: string) => {
        const extensions = [...include.matchAll(/\*\.([a-z]+)/g)].map((m) => m[1]);
        const files = await walk(workspaceRoot);
        return files
          .filter((f) => extensions.includes(path.extname(f).slice(1)))
          .filter((f) => !f.includes(`${path.sep}.storage${path.sep}`))
          .map((f) => Uri.file(f));
      },
      createFileSystemWatcher: () => {
        const create: ((uri: Uri) => void)[] = [];
        const change: ((uri: Uri) => void)[] = [];
        const remove: ((uri: Uri) => void)[] = [];
        watchers.push({
          emit(kind, uri) {
            const list = kind === "create" ? create : kind === "change" ? change : remove;
            for (const handler of list) handler(uri);
          },
        });
        return {
          onDidCreate: (h: (uri: Uri) => void) => create.push(h),
          onDidChange: (h: (uri: Uri) => void) => change.push(h),
          onDidDelete: (h: (uri: Uri) => void) => remove.push(h),
          dispose() {},
        };
      },
      onDidChangeConfiguration: () => ({ dispose() {} }),
      onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
      fs: {
        readFile: async (uri: Uri) => new Uint8Array(await fs.readFile(uri.fsPath)),
        writeFile: async (uri: Uri, data: Uint8Array) => {
          await fs.mkdir(path.dirname(uri.fsPath), { recursive: true });
          await fs.writeFile(uri.fsPath, data);
        },
        createDirectory: async (uri: Uri) => {
          await fs.mkdir(uri.fsPath, { recursive: true });
        },
        stat: async (uri: Uri) => {
          const stat = await fs.stat(uri.fsPath);
          return { size: stat.size, mtime: stat.mtimeMs, ctime: stat.birthtimeMs, type: 1 };
        },
      },
    },
  };

  const context = {
    extensionUri: Uri.file(process.cwd()),
    storageUri: Uri.file(storageRoot),
    subscriptions: [] as { dispose(): void }[],
    workspaceState,
  };

  return { vscode, context, panels, watchers, commands, configuration };
}
