/**
 * Canvas capture: MarginNote-style excerpting of Zotero annotations into Canvas
 * text Cards and Markdown notes, plus merging the many small Cards that makes.
 * Everything is registered through the plugin, so unloading it releases all of it.
 */

import { EditorView } from "@codemirror/view";
import { clipboard } from "electron";
import { ItemView, Menu, Notice, editorInfoField, type EventRef, type WorkspaceLeaf } from "obsidian";
import type UnizeroPlugin from "../main";
import {
  addCardToMap,
  mergeSelectedCards,
  selectedTextCardCount,
  type CanvasEditorInfo,
  type CanvasRuntime,
  type CanvasView,
} from "./canvasCard";
import { formatExcerpt, parseZoteroExcerpt } from "./excerpt";

export type CaptureMode = "editor" | "map" | "off";

export const CAPTURE_MODES: readonly CaptureMode[] = ["editor", "map", "off"];

export const CAPTURE_MODE_LABELS: Record<CaptureMode, string> = {
  editor: "Auto capture into the edited Card or note",
  map: "Add to the map: a new Card in the open Canvas",
  off: "Off",
};

const STATUS_LABELS: Record<CaptureMode, string> = {
  editor: "Capture: Auto",
  map: "Capture: Map",
  off: "Capture: Off",
};

const POLL_INTERVAL = 800;

export function isCaptureMode(value: unknown): value is CaptureMode {
  return CAPTURE_MODES.includes(value as CaptureMode);
}

export class CanvasCapture {
  private lastClipboardText = "";
  private focusedAtLastPoll = false;
  private pollTimer: number | null = null;
  private statusBarItem: HTMLElement | null = null;
  private lastCanvasLeaf: WorkspaceLeaf | null = null;

  constructor(private readonly plugin: UnizeroPlugin) {}

  get mode(): CaptureMode {
    return this.plugin.settings.captureMode;
  }

  register(): void {
    const { plugin } = this;

    this.trackCanvasLeaves();
    this.registerMerge();
    plugin.registerDomEvent(document, "copy", () => this.ignoreOwnCopy());
    plugin.registerDomEvent(document, "cut", () => this.ignoreOwnCopy());
    plugin.register(() => this.stopPolling());
    this.syncPolling();

    this.statusBarItem = plugin.addStatusBarItem();
    this.statusBarItem.setAttribute("aria-label", "UniZero Canvas capture: click to choose a mode");
    this.statusBarItem.addClass("mod-clickable");
    plugin.registerDomEvent(this.statusBarItem, "click", (event) => this.showModeMenu(event));
    this.updateStatusBar();

    for (const mode of CAPTURE_MODES) {
      plugin.addCommand({
        id: `capture-mode-${mode}`,
        name: `Canvas capture: ${mode === "off" ? "Turn off" : `Set mode: ${CAPTURE_MODE_LABELS[mode]}`}`,
        callback: () => { void this.setMode(mode); },
      });
    }
    plugin.addCommand({
      id: "capture-toggle-auto",
      name: "Canvas capture: Toggle auto capture",
      callback: () => { void this.setMode(this.mode === "editor" ? "off" : "editor"); },
    });
    plugin.addCommand({
      id: "capture-toggle-map",
      name: "Canvas capture: Toggle Add to the map",
      callback: () => { void this.setMode(this.mode === "map" ? "off" : "map"); },
    });
    plugin.addCommand({
      id: "capture-cycle-mode",
      name: "Canvas capture: Cycle mode",
      callback: () => { void this.cycleMode(); },
    });
    plugin.addCommand({
      id: "capture-show-status",
      name: "Canvas capture: Show status",
      callback: () => {
        let target = "";
        if (this.mode === "editor") {
          const editor = focusedEditor();
          target = editor ? `; editing ${targetName(editor)}` : "; no Card or note is being edited";
        } else if (this.mode === "map") {
          target = this.targetCanvas() ? "; a Canvas is open" : "; no Canvas is open";
        }
        new Notice(`UniZero Canvas capture: ${CAPTURE_MODE_LABELS[this.mode]}${target}.`, 6000);
      },
    });
  }

  async setMode(mode: CaptureMode): Promise<void> {
    this.plugin.settings.captureMode = mode;
    this.syncPolling();
    await this.plugin.saveSettings("none");
    this.updateStatusBar();
    new Notice(`UniZero Canvas capture: ${CAPTURE_MODE_LABELS[mode]}.`);
  }

  private async cycleMode(): Promise<void> {
    const next = CAPTURE_MODES[(CAPTURE_MODES.indexOf(this.mode) + 1) % CAPTURE_MODES.length];
    await this.setMode(next);
  }

  private showModeMenu(event: MouseEvent): void {
    const menu = new Menu();
    for (const mode of CAPTURE_MODES) {
      menu.addItem((item) => item
        .setTitle(CAPTURE_MODE_LABELS[mode])
        .setChecked(mode === this.mode)
        .onClick(() => { void this.setMode(mode); }));
    }
    menu.showAtMouseEvent(event);
  }

  private updateStatusBar(): void {
    this.statusBarItem?.setText(STATUS_LABELS[this.mode]);
  }

  // --- Clipboard polling: auto capture and Add to the map -----------------

  private syncPolling(): void {
    if (this.mode === "off") {
      this.stopPolling();
      return;
    }
    if (this.pollTimer !== null) { return; }
    // Don't paste what was copied before the switch.
    this.lastClipboardText = clipboard.readText();
    this.focusedAtLastPoll = obsidianHasFocus();
    this.pollTimer = window.setInterval(() => this.pollClipboard(), POLL_INTERVAL);
  }

  private stopPolling(): void {
    if (this.pollTimer === null) { return; }
    window.clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  private ignoreOwnCopy(): void {
    if (this.pollTimer === null) { return; }
    // The clipboard is written after the event's handlers have run.
    window.setTimeout(() => { this.lastClipboardText = clipboard.readText(); }, 0);
  }

  private pollClipboard(): void {
    try {
      // Obsidian kept focus since the last poll, so the copy or cut happened here
      // (moving or editing text). Canvas Card editors live in iframes whose copy
      // events never reach `ignoreOwnCopy`, so focus is the reliable signal.
      const focused = obsidianHasFocus();
      const copiedInObsidian = focused && this.focusedAtLastPoll;
      this.focusedAtLastPoll = focused;

      const text = clipboard.readText();
      if (!text || text === this.lastClipboardText) { return; }
      this.lastClipboardText = text;
      if (copiedInObsidian) { return; }

      const excerpt = parseZoteroExcerpt(text);
      if (!excerpt) { return; }

      if (this.mode === "map") {
        this.addToMap(formatExcerpt(excerpt));
        return;
      }

      const editor = focusedEditor();
      if (!editor) {
        new Notice("UniZero: Zotero annotation copied, but no Canvas Card or note is being edited.");
        return;
      }

      const insert = `\n${formatExcerpt(excerpt)}\n`;
      const { from, to } = editor.state.selection.main;
      editor.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + insert.length },
        scrollIntoView: true,
      });
      new Notice(`UniZero: excerpt inserted into ${targetName(editor)}.`);
    } catch (error) {
      console.error("UniZero: Canvas capture", error);
      new Notice("UniZero: could not insert the excerpt; see the developer console.");
    }
  }

  private addToMap(text: string): void {
    const canvas = this.targetCanvas();
    if (!canvas) {
      new Notice("UniZero: Zotero annotation copied, but no Canvas is open to add it to.");
      return;
    }
    const status = addCardToMap(canvas, text);
    if (status === "inserted") {
      new Notice("UniZero: excerpt added to the Canvas as a new Card.");
    } else if (status === "unsupported") {
      new Notice("UniZero: this version of Canvas offers no way to add a Card.");
    } else {
      new Notice("UniZero: could not add the excerpt; see the developer console.");
    }
  }

  // --- Merge Cards -------------------------------------------------------

  private registerMerge(): void {
    const { plugin } = this;
    plugin.addCommand({
      id: "canvas-merge-cards",
      name: "Canvas: Merge selected Cards",
      checkCallback: (checking) => {
        const canvas = activeCanvas(plugin);
        if (!canvas || selectedTextCardCount(canvas) < 2) { return false; }
        if (!checking) { mergeAndReport(canvas); }
        return true;
      },
    });

    // Undocumented: the menu Canvas shows above a selection.
    const on = plugin.app.workspace.on.bind(plugin.app.workspace) as unknown as (
      name: string,
      callback: (menu: Menu, canvas: CanvasRuntime) => void,
    ) => EventRef;
    plugin.registerEvent(on("canvas:selection-menu", (menu, canvas) => {
      if (selectedTextCardCount(canvas) < 2) { return; }
      menu.addItem((item) => item
        .setTitle("Merge Cards")
        .setIcon("combine")
        .onClick(() => mergeAndReport(canvas)));
    }));
  }

  // --- Canvas targets ------------------------------------------------------

  private trackCanvasLeaves(): void {
    const { workspace } = this.plugin.app;
    const remember = (leaf: WorkspaceLeaf | null) => {
      if (leaf?.view.getViewType() === "canvas") { this.lastCanvasLeaf = leaf; }
    };
    remember(workspace.getMostRecentLeaf());
    this.plugin.registerEvent(workspace.on("active-leaf-change", remember));
    this.plugin.register(() => { this.lastCanvasLeaf = null; });
  }

  /** The active Canvas, or the one last active while Obsidian sits behind Zotero. */
  private targetCanvas(): CanvasRuntime | null {
    const active = activeCanvas(this.plugin);
    if (active) { return active; }
    const leaf = this.lastCanvasLeaf;
    if (!leaf || !this.plugin.app.workspace.getLeavesOfType("canvas").includes(leaf)) { return null; }
    return (leaf.view as CanvasView).canvas ?? null;
  }
}

function activeCanvas(plugin: UnizeroPlugin): CanvasRuntime | null {
  const view = plugin.app.workspace.getActiveViewOfType(ItemView);
  return view?.getViewType() === "canvas" ? (view as CanvasView).canvas ?? null : null;
}

function mergeAndReport(canvas: CanvasRuntime): void {
  const { status, merged } = mergeSelectedCards(canvas);
  if (status === "merged") {
    new Notice(`UniZero: merged ${merged} Canvas Cards.`);
  } else if (status === "too-few") {
    new Notice("UniZero: select at least two text Cards to merge.");
  } else if (status === "not-text") {
    new Notice("UniZero: only text Cards can be merged; deselect files, links, and groups.");
  } else if (status === "unsupported") {
    new Notice("UniZero: this version of Canvas offers no way to merge Cards.");
  } else {
    new Notice("UniZero: could not merge the Cards; see the developer console.");
  }
}

/**
 * The Obsidian editor holding keyboard focus. Canvas renders each Card's editor
 * inside an iframe, so focus is followed down through frames. `activeElement`,
 * unlike `hasFocus`, survives the window losing focus to Zotero.
 */
function focusedEditor(): EditorView | null {
  let element = activeDocument.activeElement;
  while (element?.tagName === "IFRAME") {
    element = (element as HTMLIFrameElement).contentDocument?.activeElement ?? null;
  }
  if (!element?.classList.contains("cm-content")) { return null; }
  const editor = EditorView.findFromDOM(element as HTMLElement);
  // Only Obsidian's own note and Card editors carry editor info.
  return editor?.state.field(editorInfoField, false) ? editor : null;
}

/** True while any Obsidian window, including a focused Card iframe inside it, has focus. */
function obsidianHasFocus(): boolean {
  return activeDocument.hasFocus();
}

function targetName(editor: EditorView): string {
  const info = editor.state.field(editorInfoField, false) as unknown as CanvasEditorInfo | undefined;
  return info?.node ? "the edited Canvas Card" : "the edited note";
}

