import type { GraphMode } from "../shared/protocol.ts";
import { DEFAULT_SETTINGS, type GraphSettings } from "../shared/settings.ts";

export interface UiCallbacks {
  onChange: (settings: GraphSettings, needsReheat: boolean) => void;
  onFit: () => void;
  onAnimate: (state: "play" | "pause" | "reset") => void;
}

const GROUP_PALETTE = ["#e5534b", "#d29922", "#3fb950", "#58a6ff", "#bc8cff", "#f778ba"];

/**
 * The floating settings panel: Filters, Groups, Display, Forces — the same four sections Obsidian
 * exposes, plus the local-graph depth slider.
 *
 * Controls are declared as data and rendered once; changes mutate the settings object in place and
 * report whether the change requires the layout to re-heat.
 */
export class SettingsPanel {
  private readonly root: HTMLElement;
  private readonly body: HTMLElement;
  private groupList: HTMLElement;
  private settings: GraphSettings;
  private mode: GraphMode;
  private open = false;
  private depthRow: HTMLElement | undefined;

  constructor(
    container: HTMLElement,
    settings: GraphSettings,
    mode: GraphMode,
    private readonly callbacks: UiCallbacks,
  ) {
    this.settings = settings;
    this.mode = mode;

    this.root = el("div", "kg-panel");
    const header = el("div", "kg-panel-header");
    const title = el("span", "kg-panel-title");
    title.textContent = "Graph settings";
    const reset = button("Restore defaults", () => this.restoreDefaults());
    reset.classList.add("kg-link-button");
    header.append(title, reset);

    this.body = el("div", "kg-panel-body");
    this.root.append(header, this.body);

    const toggle = button("⚙", () => this.setOpen(!this.open));
    toggle.className = "kg-cog";
    toggle.title = "Graph settings";
    toggle.setAttribute("aria-label", "Graph settings");

    container.append(toggle, this.root);
    this.groupList = el("div", "kg-groups");
    this.build();
    this.setOpen(false);
  }

  private setOpen(open: boolean): void {
    this.open = open;
    this.root.classList.toggle("kg-open", open);
  }

  setMode(mode: GraphMode): void {
    this.mode = mode;
    if (this.depthRow) this.depthRow.style.display = mode === "local" ? "" : "none";
  }

  replaceSettings(settings: GraphSettings): void {
    this.settings = settings;
    this.body.replaceChildren();
    this.build();
  }

  private emit(needsReheat: boolean): void {
    this.callbacks.onChange(this.settings, needsReheat);
  }

  private restoreDefaults(): void {
    this.settings = structuredClone(DEFAULT_SETTINGS);
    this.body.replaceChildren();
    this.build();
    this.emit(true);
  }

  private build(): void {
    const filters = this.section("Filters", true);
    filters.append(
      textRow("Search files", this.settings.filters.search, (value) => {
        this.settings.filters.search = value;
        this.emit(false);
      }),
    );
    this.depthRow = sliderRow("Depth", this.settings.filters.depth, 1, 5, 1, (value) => {
      this.settings.filters.depth = value;
      this.emit(true);
    });
    this.depthRow.style.display = this.mode === "local" ? "" : "none";
    filters.append(this.depthRow);
    filters.append(
      toggleRow("Tags", this.settings.filters.showTags, (value) => {
        this.settings.filters.showTags = value;
        this.emit(true);
      }),
      toggleRow("Attachments", this.settings.filters.showAttachments, (value) => {
        this.settings.filters.showAttachments = value;
        this.emit(true);
      }),
      toggleRow("Existing files only", this.settings.filters.existingOnly, (value) => {
        this.settings.filters.existingOnly = value;
        this.emit(true);
      }),
      toggleRow("Orphans (unlinked notes)", this.settings.filters.showOrphans, (value) => {
        this.settings.filters.showOrphans = value;
        this.emit(true);
      }),
    );

    const groups = this.section("Groups", false);
    this.groupList = el("div", "kg-groups");
    groups.append(this.groupList);
    const add = button("New group", () => {
      this.settings.groups.push({
        query: "",
        color: GROUP_PALETTE[this.settings.groups.length % GROUP_PALETTE.length],
      });
      this.renderGroups();
      this.emit(false);
    });
    add.className = "kg-add-group";
    groups.append(add);
    this.renderGroups();

    const display = this.section("Display", false);
    display.append(
      toggleRow("Arrows", this.settings.display.arrows, (value) => {
        this.settings.display.arrows = value;
        this.emit(false);
      }),
      sliderRow("Text fade threshold", this.settings.display.textFadeThreshold, 0, 1, 0.01, (v) => {
        this.settings.display.textFadeThreshold = v;
        this.emit(false);
      }),
      sliderRow("Node size", this.settings.display.nodeSize, 0.2, 4, 0.05, (v) => {
        this.settings.display.nodeSize = v;
        this.emit(false);
      }),
      sliderRow("Link thickness", this.settings.display.linkThickness, 0.2, 4, 0.05, (v) => {
        this.settings.display.linkThickness = v;
        this.emit(false);
      }),
    );
    const animate = el("div", "kg-row kg-buttons");
    animate.append(
      button("Animate", () => this.callbacks.onAnimate("play")),
      button("Pause", () => this.callbacks.onAnimate("pause")),
      button("Reset", () => this.callbacks.onAnimate("reset")),
      button("Fit", () => this.callbacks.onFit()),
    );
    display.append(animate);

    const forces = this.section("Forces", false);
    forces.append(
      sliderRow("Center force", this.settings.forces.centerForce, 0, 1, 0.01, (v) => {
        this.settings.forces.centerForce = v;
        this.emit(true);
      }),
      sliderRow("Repel force", this.settings.forces.repelForce, 0, 1, 0.01, (v) => {
        this.settings.forces.repelForce = v;
        this.emit(true);
      }),
      sliderRow("Link force", this.settings.forces.linkForce, 0, 1, 0.01, (v) => {
        this.settings.forces.linkForce = v;
        this.emit(true);
      }),
      sliderRow("Link distance", this.settings.forces.linkDistance, 10, 250, 1, (v) => {
        this.settings.forces.linkDistance = v;
        this.emit(true);
      }),
    );
  }

  private renderGroups(): void {
    this.groupList.replaceChildren();
    this.settings.groups.forEach((rule, index) => {
      const row = el("div", "kg-row kg-group-row");
      const color = document.createElement("input");
      color.type = "color";
      color.value = rule.color;
      color.className = "kg-color";
      color.addEventListener("input", () => {
        rule.color = color.value;
        this.emit(false);
      });

      const query = document.createElement("input");
      query.type = "text";
      query.value = rule.query;
      query.placeholder = "search query";
      query.className = "kg-input";
      query.addEventListener("input", () => {
        rule.query = query.value;
        this.emit(false);
      });

      const remove = button("✕", () => {
        this.settings.groups.splice(index, 1);
        this.renderGroups();
        this.emit(false);
      });
      remove.className = "kg-icon-button";
      remove.title = "Delete group";

      row.append(color, query, remove);
      this.groupList.append(row);
    });
  }

  private section(title: string, expanded: boolean): HTMLElement {
    const wrapper = el("details", "kg-section");
    (wrapper as HTMLDetailsElement).open = expanded;
    const summary = el("summary", "kg-section-title");
    summary.textContent = title;
    const content = el("div", "kg-section-body");
    wrapper.append(summary, content);
    this.body.append(wrapper);
    return content;
  }
}

function el(tag: string, className: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

function button(label: string, onClick: () => void): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.textContent = label;
  node.addEventListener("click", onClick);
  return node;
}

function labelled(text: string): { row: HTMLElement; label: HTMLElement } {
  const row = el("div", "kg-row");
  const label = el("label", "kg-label");
  label.textContent = text;
  row.append(label);
  return { row, label };
}

function toggleRow(text: string, value: boolean, onChange: (value: boolean) => void): HTMLElement {
  const { row } = labelled(text);
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = value;
  input.className = "kg-checkbox";
  input.addEventListener("change", () => onChange(input.checked));
  row.append(input);
  return row;
}

function textRow(text: string, value: string, onChange: (value: string) => void): HTMLElement {
  const { row } = labelled(text);
  const input = document.createElement("input");
  input.type = "search";
  input.value = value;
  input.placeholder = 'path:notes tag:idea -draft "exact phrase"';
  input.className = "kg-input";
  let timer: number | undefined;
  input.addEventListener("input", () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => onChange(input.value), 120) as unknown as number;
  });
  row.append(input);
  return row;
}

function sliderRow(
  text: string,
  value: number,
  min: number,
  max: number,
  step: number,
  onChange: (value: number) => void,
): HTMLElement {
  const { row } = labelled(text);
  const input = document.createElement("input");
  input.type = "range";
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);
  input.className = "kg-slider";
  const readout = el("span", "kg-readout");
  readout.textContent = format(value);
  input.addEventListener("input", () => {
    const next = Number(input.value);
    readout.textContent = format(next);
    onChange(next);
  });
  row.append(input, readout);
  return row;
}

function format(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}
