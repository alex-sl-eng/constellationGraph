import { buildAdjacency } from "../graph/serialize.ts";
import { NodeKind, type Adjacency, type GraphPayload } from "../graph/types.ts";
import type {
  GraphMode,
  HostMessage,
  SimRequest,
  SimResponse,
  ViewConfig,
  ViewMessage,
} from "../shared/protocol.ts";
import type { GraphSettings } from "../shared/settings.ts";
import { Camera, clamp } from "./camera.ts";
import { computeVisibility, type FilterResult } from "./filter.ts";
import { SpatialGrid } from "./hittest.ts";
import { LabelLayer } from "./labels.ts";
import { Renderer, RendererError, STRIDES } from "./renderer.ts";
import type { SettingsPanel } from "./ui.ts";

declare function acquireVsCodeApi(): {
  postMessage(message: ViewMessage): void;
  getState(): unknown;
  setState(state: unknown): void;
};

const vscode = acquireVsCodeApi();

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

interface Palette {
  note: Rgba;
  placeholder: Rgba;
  attachment: Rgba;
  tag: Rgba;
  link: Rgba;
  arrow: Rgba;
  active: Rgba;
  label: string;
}

const DIM = 0.18;

class GraphApp {
  private readonly glCanvas = document.getElementById("gl") as HTMLCanvasElement;
  private readonly labelCanvas = document.getElementById("labels") as HTMLCanvasElement;
  private readonly statusEl = document.getElementById("status")!;
  private readonly hintEl = document.getElementById("hint")!;
  private readonly menuEl = document.getElementById("menu")!;
  private readonly camera = new Camera();
  private readonly grid = new SpatialGrid();
  private renderer: Renderer | undefined;
  private labels: LabelLayer | undefined;

  private payload: GraphPayload | undefined;
  private adjacency: Adjacency | undefined;
  private positions: Float32Array = new Float32Array(0);
  private visibility: FilterResult | undefined;
  private labelOrder: Uint32Array = new Uint32Array(0);
  private revealRank: Uint32Array = new Uint32Array(0);
  private settings!: GraphSettings;
  private config: ViewConfig = { maxNodes: 20000, labelCap: 250, persistPositions: true };
  private mode: GraphMode = "global";
  private seedIndex: number | undefined;
  private activeIndex: number | undefined;

  private worker: Worker | undefined;
  private blobWorkerUrl: string | undefined;
  private alpha = 1;
  private running = false;
  private frameQueued = false;
  private geometryDirty = true;
  private hover = -1;
  private focus: Set<number> | null = null;
  private dragIndex = -1;
  private dragMoved = false;
  private pointerDown = false;
  private lastPointer = { x: 0, y: 0 };
  private animating = false;
  private pendingFit = true;
  private refitOnSettle = true;
  private revealCount = 0;
  private palette: Palette;
  private saveTimer: number | undefined;
  private hidden = false;
  private panel: SettingsPanel | undefined;
  private indexing = false;
  private fileCount = 0;

  constructor() {
    this.palette = readPalette();
    this.bindPointer();
    this.bindKeyboard();

    new ResizeObserver(() => this.onResize()).observe(document.body);
    document.addEventListener("visibilitychange", () => {
      this.hidden = document.hidden;
      this.postToWorker({ type: "run", running: !this.hidden && !this.settled });
      if (!this.hidden) this.requestFrame();
    });
    window.addEventListener("beforeunload", () => this.savePositions());

    window.addEventListener("message", (event: MessageEvent<HostMessage>) => {
      void this.onHostMessage(event.data);
    });
    vscode.postMessage({ type: "ready" });
  }

  private get settled(): boolean {
    return this.alpha < 0.001;
  }

  private async onHostMessage(message: HostMessage): Promise<void> {
    switch (message.type) {
      case "graph": {
        this.settings = message.settings;
        this.config = message.config;
        this.mode = message.mode;
        this.indexing = message.stats.indexing;
        this.fileCount = message.stats.files;
        await this.ensureUi();
        this.setPayload(message.payload, message.positions);
        this.seedIndex = indexOfPath(this.payload!, message.seedPath);
        this.activeIndex = indexOfPath(this.payload!, message.activePath);
        this.panel?.setMode(this.mode);
        this.refilter(true);
        break;
      }
      case "active": {
        if (!this.payload) return;
        this.activeIndex = indexOfPath(this.payload, message.activePath);
        const nextSeed = indexOfPath(this.payload, message.seedPath);
        if (this.mode === "local" && nextSeed !== this.seedIndex) {
          this.seedIndex = nextSeed;
          this.pendingFit = true;
          this.refilter(true);
        } else {
          this.geometryDirty = true;
          this.requestFrame();
        }
        break;
      }
      case "settings":
        this.settings = message.settings;
        this.panel?.replaceSettings(this.settings);
        this.refilter(true);
        break;
      case "status":
        this.indexing = message.indexing;
        this.fileCount = message.files;
        this.updateStatus();
        break;
    }
  }

  private async ensureUi(): Promise<void> {
    if (this.panel) return;
    const { SettingsPanel } = await import("./ui.ts");
    this.panel = new SettingsPanel(document.getElementById("chrome")!, this.settings, this.mode, {
      onChange: (settings, needsReheat) => {
        this.settings = settings;
        vscode.postMessage({ type: "settings", settings });
        this.postToWorker({ type: "params", params: settings.forces });
        this.refilter(needsReheat);
      },
      onFit: () => this.fit(),
      onAnimate: (state) => this.setAnimation(state),
    });
  }

  private setPayload(
    payload: GraphPayload,
    saved: Record<string, [number, number]> | undefined,
  ): void {
    const previous = this.payload;
    const previousPositions = this.positions;

    this.payload = payload;
    this.adjacency = buildAdjacency(payload.n, payload.edgeSrc, payload.edgeDst);
    const next = new Float32Array(payload.n * 2);

    // Reuse positions by id: live ones first, then persisted ones, so re-indexing never re-scrambles
    // the layout the user is looking at.
    const previousIndex = previous ? indexById(previous) : undefined;
    for (let i = 0; i < payload.n; i++) {
      const id = payload.ids[i];
      const old = previousIndex?.get(id);
      if (old !== undefined) {
        next[i * 2] = previousPositions[old * 2];
        next[i * 2 + 1] = previousPositions[old * 2 + 1];
        continue;
      }
      const stored = saved?.[id];
      if (stored) {
        next[i * 2] = stored[0];
        next[i * 2 + 1] = stored[1];
      }
    }
    this.positions = next;

    const order = Array.from({ length: payload.n }, (_, i) => i);
    order.sort(
      (a, b) => payload.inDeg[b] + payload.outDeg[b] - (payload.inDeg[a] + payload.outDeg[a]),
    );
    this.labelOrder = new Uint32Array(order);

    const byTime = order.slice().sort((a, b) => payload.ctime[a] - payload.ctime[b]);
    this.revealRank = new Uint32Array(payload.n);
    byTime.forEach((node, rank) => (this.revealRank[node] = rank));
    this.revealCount = payload.n;
    this.pendingFit = true;
    this.refitOnSettle = true;
    this.hintEl.textContent = payload.n === 0 ? "No Markdown notes found in this workspace." : "";

    void this.startWorker();
  }

  /**
   * Webviews cannot construct a Worker directly from a `vscode-webview://` URL, so the worker
   * source is fetched once and wrapped in a blob URL.
   */
  private async workerUrl(): Promise<string | undefined> {
    if (this.blobWorkerUrl) return this.blobWorkerUrl;
    const source = (document.body.dataset.worker ?? "").trim();
    if (!source) return undefined;
    try {
      const response = await fetch(source);
      const code = await response.text();
      this.blobWorkerUrl = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
      return this.blobWorkerUrl;
    } catch (error) {
      this.fail(`Could not start the layout worker: ${String(error)}`);
      return undefined;
    }
  }

  private async startWorker(): Promise<void> {
    const payload = this.payload;
    if (!payload) return;
    const url = await this.workerUrl();
    if (!url) return;
    this.worker?.terminate();
    this.worker = new Worker(url);
    this.worker.onmessage = (event: MessageEvent<SimResponse>) => this.onTick(event.data);

    const positions = this.positions.slice();
    const edgeSrc = payload.edgeSrc.slice();
    const edgeDst = payload.edgeDst.slice();
    const request: SimRequest = {
      type: "init",
      n: payload.n,
      edgeSrc,
      edgeDst,
      positions,
      params: this.settings.forces,
    };
    this.worker.postMessage(request, [positions.buffer, edgeSrc.buffer, edgeDst.buffer]);
    this.running = true;
    this.alpha = 1;
    this.sendSubgraph();
  }

  private postToWorker(request: SimRequest): void {
    if (!this.worker) return;
    if (request.type === "recycle") {
      this.worker.postMessage(request, [request.positions.buffer]);
      return;
    }
    this.worker.postMessage(request);
  }

  private onTick(response: SimResponse): void {
    const incoming = response.positions;
    this.alpha = response.alpha;
    // Swap buffers and hand the old one straight back: nothing reads it after the swap, so the
    // worker always has a spare and neither side ever allocates or copies per frame.
    const spare = this.positions;
    this.positions = incoming;
    this.geometryDirty = true;
    this.running = !this.settled;
    if (spare.length === incoming.length) {
      this.postToWorker({ type: "recycle", positions: spare });
    }
    // The first tick is the earliest point at which real positions exist, so frame the graph then,
    // and once more when the layout settles.
    if (this.pendingFit) {
      this.pendingFit = false;
      this.fit();
    } else if (this.settled && this.refitOnSettle) {
      this.refitOnSettle = false;
      this.fit();
    }
    if (this.settled) this.schedulePositionSave();
    this.requestFrame();
  }

  private refilter(reheat: boolean): void {
    const payload = this.payload;
    if (!payload || !this.adjacency) return;
    this.visibility = computeVisibility({
      payload,
      adjacency: this.adjacency,
      settings: this.settings,
      mode: this.mode,
      seedIndex: this.seedIndex,
      maxNodes: this.config.maxNodes,
    });
    this.geometryDirty = true;
    if (reheat) this.postToWorker({ type: "reheat", alpha: 0.5 });
    this.sendSubgraph();
    this.updateStatus();
    this.requestFrame();
  }

  /** Keep the layout scoped to what is on screen: hidden nodes must not push visible ones around. */
  private sendSubgraph(): void {
    const payload = this.payload;
    const visibility = this.visibility;
    if (!payload || !visibility || !this.worker) return;

    const edges = visibility.visibleEdges;
    const edgeSrc = new Uint32Array(edges.length);
    const edgeDst = new Uint32Array(edges.length);
    for (let k = 0; k < edges.length; k++) {
      edgeSrc[k] = payload.edgeSrc[edges[k]];
      edgeDst[k] = payload.edgeDst[edges[k]];
    }
    const active = visibility.visibleNodes.slice();
    this.refitOnSettle = true;
    this.worker.postMessage({ type: "subgraph", active, edgeSrc, edgeDst }, [
      active.buffer,
      edgeSrc.buffer,
      edgeDst.buffer,
    ]);
  }

  private onResize(): void {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.camera.setViewport(width, height);
    try {
      this.renderer ??= new Renderer(this.glCanvas);
      this.labels ??= new LabelLayer(this.labelCanvas);
    } catch (error) {
      this.fail(error);
      return;
    }
    this.renderer.resize(width, height, dpr);
    this.labels.resize(width, height, dpr);
    this.geometryDirty = true;
    this.requestFrame();
  }

  private fail(error: unknown): void {
    const message = error instanceof RendererError ? error.message : String(error);
    this.hintEl.textContent = message;
    this.hintEl.classList.add("kg-error");
    vscode.postMessage({ type: "error", message });
  }

  private requestFrame(): void {
    if (this.frameQueued || this.hidden) return;
    this.frameQueued = true;
    requestAnimationFrame(() => {
      this.frameQueued = false;
      this.draw();
      if (this.running || this.animating) this.requestFrame();
    });
  }

  private radiusOf(index: number): number {
    const payload = this.payload!;
    const degree = payload.inDeg[index] + payload.outDeg[index] * 0.25;
    const kind = payload.kinds[index];
    const base = kind === NodeKind.Tag ? 3.2 : kind === NodeKind.Placeholder ? 2.6 : 3.6;
    return (base + Math.sqrt(degree) * 2.1) * this.settings.display.nodeSize;
  }

  private colorFor(index: number): Rgba {
    const payload = this.payload!;
    const group = this.visibility!.group[index];
    if (group >= 0) {
      const parsed = parseColor(this.settings.groups[group]?.color ?? "#888888");
      if (parsed) return parsed;
    }
    if (index === this.activeIndex) return this.palette.active;
    switch (payload.kinds[index]) {
      case NodeKind.Placeholder:
        return this.palette.placeholder;
      case NodeKind.Attachment:
        return this.palette.attachment;
      case NodeKind.Tag:
        return this.palette.tag;
      default:
        return this.palette.note;
    }
  }

  private isRevealed(index: number): boolean {
    return !this.animating || this.revealRank[index] < this.revealCount;
  }

  private draw(): void {
    const renderer = this.renderer;
    const payload = this.payload;
    const visibility = this.visibility;
    if (!renderer || !payload || !visibility) return;

    if (this.geometryDirty) {
      this.buildGeometry(renderer, payload, visibility);
      this.geometryDirty = false;
    }
    renderer.draw(this.camera);
    this.drawLabels(payload, visibility);
  }

  private buildGeometry(renderer: Renderer, payload: GraphPayload, visibility: FilterResult): void {
    const { positions, camera } = this;
    const bounds = camera.viewBounds();
    const focus = this.focus;
    const arrowsOn = this.settings.display.arrows;
    const thickness = this.settings.display.linkThickness;

    const edges = visibility.visibleEdges;
    const linkData = renderer.stageLinks(edges.length);
    const arrowData = arrowsOn ? renderer.stageArrows(edges.length) : renderer.stageArrows(0);
    let linkCount = 0;
    let arrowCount = 0;
    const link = this.palette.link;
    const arrow = this.palette.arrow;

    for (let k = 0; k < edges.length; k++) {
      const e = edges[k];
      const s = payload.edgeSrc[e];
      const t = payload.edgeDst[e];
      if (!this.isRevealed(s) || !this.isRevealed(t)) continue;
      const ax = positions[s * 2];
      const ay = positions[s * 2 + 1];
      const bx = positions[t * 2];
      const by = positions[t * 2 + 1];
      if (
        (ax < bounds.minX && bx < bounds.minX) ||
        (ax > bounds.maxX && bx > bounds.maxX) ||
        (ay < bounds.minY && by < bounds.minY) ||
        (ay > bounds.maxY && by > bounds.maxY)
      ) {
        continue;
      }
      const focused = !focus || (focus.has(s) && focus.has(t));
      const alpha = link.a * (focused ? 1 : DIM);
      const width =
        thickness * (focused && focus ? 1.8 : 1) * Math.min(2.5, 0.8 + payload.edgeWeight[e] * 0.2);

      let at = linkCount * STRIDES.link;
      linkData[at] = ax;
      linkData[at + 1] = ay;
      linkData[at + 2] = bx;
      linkData[at + 3] = by;
      linkData[at + 4] = width;
      linkData[at + 5] = link.r;
      linkData[at + 6] = link.g;
      linkData[at + 7] = link.b;
      linkData[at + 8] = alpha;
      linkCount++;

      if (arrowsOn) {
        const dx = bx - ax;
        const dy = by - ay;
        const len = Math.hypot(dx, dy) || 1;
        at = arrowCount * STRIDES.arrow;
        arrowData[at] = bx;
        arrowData[at + 1] = by;
        arrowData[at + 2] = dx / len;
        arrowData[at + 3] = dy / len;
        arrowData[at + 4] = this.radiusOf(t);
        arrowData[at + 5] = 5 + thickness;
        arrowData[at + 6] = arrow.r;
        arrowData[at + 7] = arrow.g;
        arrowData[at + 8] = arrow.b;
        arrowData[at + 9] = arrow.a * (focused ? 1 : DIM);
        arrowCount++;
      }
    }

    const nodes = visibility.visibleNodes;
    const nodeData = renderer.stageNodes(nodes.length);
    let nodeCount = 0;
    const pad = 90 / camera.scale;

    for (let k = 0; k < nodes.length; k++) {
      const i = nodes[k];
      if (!this.isRevealed(i)) continue;
      const x = positions[i * 2];
      const y = positions[i * 2 + 1];
      if (
        x < bounds.minX - pad ||
        x > bounds.maxX + pad ||
        y < bounds.minY - pad ||
        y > bounds.maxY + pad
      ) {
        continue;
      }
      const color = this.colorFor(i);
      const focused = !focus || focus.has(i);
      const at = nodeCount * STRIDES.node;
      nodeData[at] = x;
      nodeData[at + 1] = y;
      nodeData[at + 2] = this.radiusOf(i) * (i === this.hover ? 1.35 : 1);
      nodeData[at + 3] = color.r;
      nodeData[at + 4] = color.g;
      nodeData[at + 5] = color.b;
      nodeData[at + 6] = color.a * (focused ? 1 : DIM);
      nodeCount++;
    }

    renderer.commit(nodeCount, linkCount, arrowCount);
    this.grid.build(positions, visibility.visibleNodes);
  }

  private drawLabels(payload: GraphPayload, visibility: FilterResult): void {
    if (!this.labels) return;
    const threshold = this.settings.display.textFadeThreshold;
    const gate = 0.12 + (1 - threshold) * 1.4;
    const opacity = clamp((this.camera.scale - gate) / Math.max(0.12, gate * 0.6), 0, 1);
    const focus = this.focus;

    this.labels.render({
      positions: this.positions,
      order: this.labelOrder,
      visible: visibility.nodeVisible,
      labels: payload.labels,
      radiusOf: (i) => this.radiusOf(i),
      camera: this.camera,
      cap: focus ? Math.min(this.config.labelCap, 64) : this.config.labelCap,
      opacity: focus ? 1 : opacity,
      color: this.palette.label,
      focus,
    });
  }

  private fit(): void {
    const visibility = this.visibility;
    if (!visibility || visibility.visibleNodes.length === 0) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const i of visibility.visibleNodes) {
      const x = this.positions[i * 2];
      const y = this.positions[i * 2 + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    this.camera.fit({ minX, minY, maxX, maxY });
    this.geometryDirty = true;
    this.requestFrame();
  }

  private setAnimation(state: "play" | "pause" | "reset"): void {
    const payload = this.payload;
    if (!payload) return;
    if (state === "reset") {
      this.animating = false;
      this.revealCount = payload.n;
    } else if (state === "pause") {
      this.animating = false;
    } else {
      this.animating = true;
      this.revealCount = 0;
      const step = Math.max(1, Math.round(payload.n / 240));
      const timer = setInterval(() => {
        if (!this.animating) {
          clearInterval(timer);
          return;
        }
        this.revealCount += step;
        this.geometryDirty = true;
        this.requestFrame();
        if (this.revealCount >= payload.n) {
          this.animating = false;
          clearInterval(timer);
        }
      }, 40);
    }
    this.geometryDirty = true;
    this.requestFrame();
  }

  private bindPointer(): void {
    const canvas = this.labelCanvas;

    canvas.addEventListener("pointerdown", (event) => {
      capture(canvas, event.pointerId, true);
      this.hideMenu();
      this.pointerDown = true;
      this.dragMoved = false;
      this.lastPointer = { x: event.clientX, y: event.clientY };
      const hit = this.pick(event.clientX, event.clientY);
      this.dragIndex = event.button === 0 ? hit : -1;
    });

    canvas.addEventListener("pointermove", (event) => {
      const dx = event.clientX - this.lastPointer.x;
      const dy = event.clientY - this.lastPointer.y;

      if (this.pointerDown) {
        if (Math.abs(dx) + Math.abs(dy) > 1) this.dragMoved = true;
        this.lastPointer = { x: event.clientX, y: event.clientY };
        if (this.dragIndex >= 0) {
          this.dragTo(this.dragIndex, event.clientX, event.clientY);
        } else {
          this.camera.panBy(dx, dy);
        }
        this.geometryDirty = true;
        this.requestFrame();
        return;
      }
      this.setHover(this.pick(event.clientX, event.clientY));
    });

    canvas.addEventListener("pointerup", (event) => {
      capture(canvas, event.pointerId, false);
      this.pointerDown = false;
      if (this.dragIndex >= 0) {
        this.postToWorker({ type: "unpin", index: this.dragIndex });
        if (!this.dragMoved) this.openNode(this.dragIndex, event.metaKey || event.ctrlKey);
      }
      this.dragIndex = -1;
    });

    canvas.addEventListener("pointerleave", () => this.setHover(-1));

    canvas.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.008 : 0.0018));
        this.camera.zoomAt(event.clientX, event.clientY, factor);
        this.geometryDirty = true;
        this.requestFrame();
      },
      { passive: false },
    );

    canvas.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      const index = this.pick(event.clientX, event.clientY);
      if (index >= 0) this.showMenu(index, event.clientX, event.clientY);
    });
  }

  private bindKeyboard(): void {
    window.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        this.hideMenu();
        return;
      }
      // Let text inputs (e.g. group query boxes) handle their own keystrokes.
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
      ) {
        return;
      }
      if (event.metaKey || event.ctrlKey) return;
      const step = event.shiftKey ? 160 : 60;
      switch (event.key) {
        case "+":
        case "=":
          this.camera.zoomAt(this.camera.width / 2, this.camera.height / 2, 1.2);
          break;
        case "-":
        case "_":
          this.camera.zoomAt(this.camera.width / 2, this.camera.height / 2, 1 / 1.2);
          break;
        case "ArrowLeft":
          this.camera.panBy(step, 0);
          break;
        case "ArrowRight":
          this.camera.panBy(-step, 0);
          break;
        case "ArrowUp":
          this.camera.panBy(0, step);
          break;
        case "ArrowDown":
          this.camera.panBy(0, -step);
          break;
        case "f":
          this.fit();
          return;
        case "Escape":
          this.hideMenu();
          return;
        default:
          return;
      }
      event.preventDefault();
      this.geometryDirty = true;
      this.requestFrame();
    });
  }

  private pick(clientX: number, clientY: number): number {
    if (!this.visibility) return -1;
    const x = this.camera.toWorldX(clientX);
    const y = this.camera.toWorldY(clientY);
    const reach = Math.max(14 / this.camera.scale, 12);
    const candidate = this.grid.nearest(this.positions, x, y, reach);
    if (candidate < 0) return -1;
    const dx = this.positions[candidate * 2] - x;
    const dy = this.positions[candidate * 2 + 1] - y;
    const radius = Math.max(this.radiusOf(candidate), 8 / this.camera.scale);
    return dx * dx + dy * dy <= radius * radius ? candidate : -1;
  }

  private setHover(index: number): void {
    if (index === this.hover) return;
    this.hover = index;
    this.focus = index < 0 ? null : this.neighbourhood(index);
    document.body.style.cursor = index < 0 ? "default" : "pointer";
    this.geometryDirty = true;
    this.updateStatus();
    this.requestFrame();
  }

  private neighbourhood(index: number): Set<number> {
    const set = new Set<number>([index]);
    const adjacency = this.adjacency;
    if (!adjacency) return set;
    for (let k = adjacency.offsets[index]; k < adjacency.offsets[index + 1]; k++) {
      set.add(adjacency.neighbours[k]);
    }
    return set;
  }

  private openNode(index: number, side: boolean): void {
    const payload = this.payload;
    if (!payload) return;
    const path = payload.paths[index];
    if (path) vscode.postMessage({ type: "open", path, side });
    else if (payload.kinds[index] === NodeKind.Placeholder) {
      vscode.postMessage({ type: "create", label: payload.labels[index] });
    }
  }

  private showMenu(index: number, x: number, y: number): void {
    const payload = this.payload!;
    const path = payload.paths[index];
    const items: [string, () => void][] = [];
    if (path) {
      items.push(["Open", () => vscode.postMessage({ type: "open", path, side: false })]);
      items.push([
        "Open to the side",
        () => vscode.postMessage({ type: "open", path, side: true }),
      ]);
      items.push(["Reveal in explorer", () => vscode.postMessage({ type: "reveal", path })]);
      items.push(["Copy path", () => vscode.postMessage({ type: "copyPath", path })]);
      items.push(["Focus local graph", () => vscode.postMessage({ type: "localGraph", path })]);
    } else if (payload.kinds[index] === NodeKind.Placeholder) {
      items.push([
        "Create note",
        () => vscode.postMessage({ type: "create", label: payload.labels[index] }),
      ]);
    }
    items.push([
      "Filter to this",
      () => {
        this.settings.filters.search = `"${payload.labels[index]}"`;
        this.panel?.replaceSettings(this.settings);
        vscode.postMessage({ type: "settings", settings: this.settings });
        this.refilter(false);
      },
    ]);

    this.menuEl.replaceChildren();
    for (const [label, action] of items) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.addEventListener("click", () => {
        this.hideMenu();
        action();
      });
      this.menuEl.append(button);
    }
    this.menuEl.style.left = `${Math.min(x, window.innerWidth - 190)}px`;
    this.menuEl.style.top = `${Math.min(y, window.innerHeight - 40 - items.length * 26)}px`;
    this.menuEl.classList.add("kg-open");
  }

  private hideMenu(): void {
    this.menuEl.classList.remove("kg-open");
  }

  private updateStatus(): void {
    const payload = this.payload;
    const visibility = this.visibility;
    if (!payload || !visibility) return;
    const parts = [
      `${visibility.visibleNodes.length.toLocaleString()} / ${payload.n.toLocaleString()} nodes`,
      `${visibility.visibleEdges.length.toLocaleString()} links`,
      `${this.fileCount.toLocaleString()} files`,
    ];
    if (visibility.capped) parts.push(`capped at ${this.config.maxNodes.toLocaleString()}`);
    if (this.indexing) parts.push("indexing…");
    if (this.hover >= 0) parts.push(payload.paths[this.hover] ?? payload.labels[this.hover]);
    this.statusEl.textContent = parts.join(" · ");
  }

  private schedulePositionSave(): void {
    if (!this.config.persistPositions) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.savePositions(), 800) as unknown as number;
  }

  private savePositions(): void {
    const payload = this.payload;
    if (!payload || !this.config.persistPositions) return;
    const entries: Record<string, [number, number]> = {};
    const limit = Math.min(payload.n, 20000);
    for (let i = 0; i < limit; i++) {
      entries[payload.ids[i]] = [
        Math.round(this.positions[i * 2] * 10) / 10,
        Math.round(this.positions[i * 2 + 1] * 10) / 10,
      ];
    }
    vscode.postMessage({ type: "positions", entries });
  }

  /** Drag writes straight into the live buffer so the node follows the cursor without a round-trip. */
  private dragTo(index: number, clientX: number, clientY: number): void {
    const x = this.camera.toWorldX(clientX);
    const y = this.camera.toWorldY(clientY);
    this.positions[index * 2] = x;
    this.positions[index * 2 + 1] = y;
    this.postToWorker({ type: "pin", index, x, y });
    this.running = true;
  }
}

/** Pointer capture is best-effort: synthetic pointer ids (tests, some remotes) reject it. */
function capture(element: HTMLElement, pointerId: number, acquire: boolean): void {
  try {
    if (acquire) element.setPointerCapture(pointerId);
    else element.releasePointerCapture(pointerId);
  } catch {
    // ignore
  }
}

function indexById(payload: GraphPayload): Map<string, number> {
  const map = new Map<string, number>();
  for (let i = 0; i < payload.n; i++) map.set(payload.ids[i], i);
  return map;
}

function indexOfPath(payload: GraphPayload, path: string | undefined): number | undefined {
  if (!path) return undefined;
  for (let i = 0; i < payload.n; i++) {
    if (payload.paths[i] === path) return i;
  }
  return undefined;
}

function readPalette(): Palette {
  const styles = getComputedStyle(document.body);
  const pick = (name: string, fallback: string) =>
    parseColor(styles.getPropertyValue(name).trim() || fallback) ?? parseColor(fallback)!;
  return {
    note: pick("--vscode-charts-blue", "#58a6ff"),
    placeholder: pick("--vscode-disabledForeground", "#8b949e"),
    attachment: pick("--vscode-charts-orange", "#d29922"),
    tag: pick("--vscode-charts-purple", "#bc8cff"),
    link: withAlpha(pick("--vscode-editor-foreground", "#c9d1d9"), 0.28),
    arrow: withAlpha(pick("--vscode-editor-foreground", "#c9d1d9"), 0.5),
    active: pick("--vscode-charts-red", "#f85149"),
    label: styles.getPropertyValue("--vscode-editor-foreground").trim() || "#c9d1d9",
  };
}

function withAlpha(color: Rgba, alpha: number): Rgba {
  return { ...color, a: alpha };
}

const colorProbe = document.createElement("canvas").getContext("2d")!;

function parseColor(value: string): Rgba | undefined {
  if (!value) return undefined;
  colorProbe.fillStyle = "#000000";
  colorProbe.fillStyle = value;
  const normalised = colorProbe.fillStyle;
  if (normalised.startsWith("#")) {
    const hex = normalised.slice(1);
    const size = hex.length === 3 ? 1 : 2;
    const read = (at: number) => {
      const part = hex.slice(at * size, at * size + size);
      return parseInt(size === 1 ? part + part : part, 16) / 255;
    };
    return { r: read(0), g: read(1), b: read(2), a: 1 };
  }
  const match = /rgba?\(([^)]+)\)/.exec(normalised);
  if (!match) return undefined;
  const parts = match[1].split(",").map((p) => parseFloat(p));
  return { r: parts[0] / 255, g: parts[1] / 255, b: parts[2] / 255, a: parts[3] ?? 1 };
}

new GraphApp();
