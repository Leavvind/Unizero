/**
 * The UniZero item-pane section: the selected paper's Raw and Canvas, and its links,
 * in the library and the reader's sidebar (docs/UNICONNECTION.md §4.1).
 *
 * Toolbar: Raw opens the paper's Raw in Obsidian, or, when it has none, converts the
 * PDF with the default template (the runtime panel opens and tracks the job); Canvas
 * opens the paper's Canvas in Obsidian, creating an empty one first when it has none.
 * Shift-click opens either with Zotero's own handler instead. Uniconnection opens the
 * paper's page in the Uniconnection tab.
 *
 * Forward links: the papers this paper's Raw and Canvas mention. Backward links: the
 * papers whose Raw or Canvas mentions it, and the Vault notes that do. A paper row
 * folds open to its passages, each with PDF anchors and the Raw or Canvas holding it
 * (opened in Obsidian at the line or card); a Vault note opens at its first mention.
 *
 * Rendering reads only local state: the memory-only paper-link index, refreshed from
 * the Raw / Canvas files (unchanged files are not reread), and the Vault snapshots.
 * Nothing reaches a provider or the runtime unless a button is clicked; the only
 * writes are `+ Canvas` and Convert.
 *
 * Host traps (from the retired References section): the item pane is XHTML, so every
 * element is created in the XHTML namespace and no `<button>` is used; the body adds
 * no `<link rel="localization">` (removing one when a reader tab closes drops the
 * add-on's FTL from the main document, see hooks.onMainWindowLoad); and the reader
 * may not be registered yet when onItemChange runs, so the section is never hidden on
 * the strength of Zotero.Reader.
 */

import { config } from "../../package.json";
import { convertItems } from "../features/conversion/commands";
import { defaultTemplateId } from "../features/conversion/settings";
import { canvasAttachment, ensureCanvasAttachment } from "../zotero/canvasAdapter";
import { attachmentSummary, rawAttachment } from "../zotero/literatureCollectionAdapter";
import { libraryHit } from "../zotero/librarySearch";
import { launchObsidianURL } from "../zotero/obsidianLaunch";
import { paperLinks } from "../zotero/paperLinkSources";
import { openPdfAnchor } from "../zotero/pdfAnchors";
import { vaultMentions } from "../zotero/vaultMentionStore";
import { pdfAnchorPage } from "@unizero/links";
import { noteConversionFailure } from "./notices";
import {
  backwardRows,
  fileActions,
  forwardRows,
  sectionSummary,
  type SectionPassage,
  type SectionRow,
  type SectionSource,
} from "./paperSectionModel";
import { obsidianNoteURL, obsidianSourceURL, paperCredit } from "./unizeroHomeModel";
import { create, localizer } from "./xhtml";

const t = localizer("section");

const PANE_ID = "links";
const CLASS = "unizero-section";
const STYLE_ID = `${config.addonRef}-section-style`;
const SHOWN_TABS = new Set(["library", "reader"]);
/**
 * Selecting papers reuses the last pass for this long instead of checking every
 * Raw and Canvas again. Coming back to Zotero (where Obsidian's edits show up)
 * and the toolbar's ↻ always check.
 */
const REFRESH_GAP_MS = 30_000;

type ListKind = "forward" | "backward";

interface SectionState {
  item?: Zotero.Item;
  generation: number;
  /** Paper rows folded open, by `kind|key`. */
  open: Set<string>;
  notice?: string;
  /** The notice is a failed file read, cleared once a later read succeeds. */
  loadFailed?: boolean;
  summary?: (text: string) => void;
  /** What the last draw showed (see `drawnKey`): a load that changes none of it skips the redraw. */
  drawn?: string;
}

export interface PaperSectionDeps {
  /** Open the paper's page in the Uniconnection tab. */
  openPaper(win: Window, item: Zotero.Item): void;
}

/** The paper a selected item stands for: itself, or the parent of an attachment or note. */
function paperOf(item: Zotero.Item | undefined): Zotero.Item | undefined {
  if (!item || item.deleted) { return; }
  if (item.isRegularItem()) { return item; }
  const parent = item.parentItem;
  return parent && parent.isRegularItem() && !parent.deleted ? parent : undefined;
}

function itemOf(libraryID: number, itemKey: string): Zotero.Item | undefined {
  const item = Zotero.Items.getByLibraryAndKey(libraryID, itemKey) as Zotero.Item | false;
  return item && !item.deleted && item.isRegularItem() ? item : undefined;
}

function scoped(item: Zotero.Item): string {
  return `${item.libraryID}:${item.key}`;
}

function message(error: unknown): string {
  return String((error as Error)?.message || error);
}

export class PaperSection {
  private paneID?: string;
  private readonly states = new Map<HTMLElement, SectionState>();
  /** Each main window, with the activate listener that marks the files as possibly changed. */
  private readonly windows = new Map<Window, (event: Event) => void>();
  /** Documents holding the section's stylesheet: every one the section draws in. */
  private readonly styled = new Set<Document>();
  private readonly converting = new Set<string>();
  private readonly creating = new Set<string>();
  private unsubscribeVault?: () => void;
  private lastRefresh = 0;
  private loaded = false;

  public constructor(private readonly deps: PaperSectionDeps) {}

  /**
   * Per main window: the activate listener and the stylesheet. The section itself is
   * registered once for all windows, so it can draw in a window before (or without)
   * this running there; `draw` styles its own document too.
   */
  public register(win: Window): void {
    if (!this.windows.has(win)) {
      // `activate`, not `focus`: only switching back from another app (Obsidian) can mean
      // edited files; focus moving between the reader and the item pane cannot.
      const onActivate = () => { this.filesMayHaveChanged(); };
      win.addEventListener("activate", onActivate);
      this.windows.set(win, onActivate);
    }
    this.addStyle(win.document);
    this.registerSection();
  }

  public unregister(win: Window): void {
    const onActivate = this.windows.get(win);
    if (onActivate) { win.removeEventListener("activate", onActivate); }
    this.windows.delete(win);
    this.removeStyle(win.document);
    for (const body of [...this.states.keys()]) {
      if (body.ownerDocument?.defaultView === win) { this.states.delete(body); }
    }
  }

  public shutdown(): void {
    if (this.paneID) {
      (Zotero as any).ItemPaneManager?.unregisterSection(this.paneID);
      this.paneID = undefined;
    }
    this.unsubscribeVault?.();
    this.unsubscribeVault = undefined;
    for (const win of [...this.windows.keys()]) { this.unregister(win); }
    for (const doc of [...this.styled]) { this.removeStyle(doc); }
    this.states.clear();
  }

  private registerSection(): void {
    if (this.paneID) { return; }
    const manager = (Zotero as any).ItemPaneManager;
    if (!manager?.registerSection) {
      ztoolkit.log("[section] Zotero.ItemPaneManager.registerSection is unavailable");
      return;
    }
    const registered = manager.registerSection({
      paneID: PANE_ID,
      pluginID: config.addonID,
      bodyXHTML: "",
      header: {
        l10nID: `${config.addonRef}-section-header`,
        icon: `chrome://${config.addonRef}/content/icons/links.svg`,
      },
      sidenav: {
        l10nID: `${config.addonRef}-section-sidenav`,
        icon: `chrome://${config.addonRef}/content/icons/links-sidenav.svg`,
      },
      onInit: ({ body }: any) => {
        this.states.set(body, { generation: 0, open: new Set() });
      },
      onDestroy: ({ body }: any) => {
        this.states.delete(body);
        const doc = body?.ownerDocument as Document | undefined;
        // A document no main window registered keeps the style only while it shows a section.
        if (doc && !this.windows.has(doc.defaultView as Window)
          && ![...this.states.keys()].some((other) => other.ownerDocument === doc)) {
          this.removeStyle(doc);
        }
      },
      onItemChange: ({ body, item, tabType, setEnabled }: any) => {
        const paper = SHOWN_TABS.has(tabType) ? paperOf(item) : undefined;
        setEnabled(Boolean(paper));
        const state = this.state(body);
        if (state.item?.id !== paper?.id) {
          state.open.clear();
          state.notice = undefined;
          state.loadFailed = false;
        }
        state.item = paper;
        return true;
      },
      onRender: ({ body }: any) => {
        this.draw(body);
      },
      onAsyncRender: async ({ body, setSectionSummary }: any) => {
        const state = this.state(body);
        state.summary = typeof setSectionSummary === "function" ? setSectionSummary : undefined;
        await this.load(body);
      },
    });
    if (typeof registered === "string") { this.paneID = registered; }
    this.unsubscribeVault ||= vaultMentions.subscribe(() => this.drawAll());
  }

  private addStyle(doc: Document): void {
    this.styled.add(doc);
    if (doc.getElementById(STYLE_ID)) { return; }
    const style = create(doc, "style");
    style.id = STYLE_ID;
    style.textContent = SECTION_CSS;
    doc.documentElement.appendChild(style);
  }

  private removeStyle(doc: Document): void {
    this.styled.delete(doc);
    try {
      doc.getElementById(STYLE_ID)?.remove();
    } catch { /* the document is gone */ }
  }

  private state(body: HTMLElement): SectionState {
    let state = this.states.get(body);
    if (!state) {
      state = { generation: 0, open: new Set() };
      this.states.set(body, state);
    }
    return state;
  }

  /** Bring the link index up to date with the files, then redraw this body. */
  private async load(body: HTMLElement, force = false): Promise<void> {
    const state = this.states.get(body);
    if (!state?.item) { return; }
    const generation = ++state.generation;
    if (force || !this.loaded || Date.now() - this.lastRefresh > REFRESH_GAP_MS) {
      try {
        // Every library's Raw and Canvas: a mention may cross libraries.
        await Promise.all([paperLinks.refresh(), vaultMentions.ready()]);
        this.lastRefresh = Date.now();
        this.loaded = true;
        if (state.loadFailed) { state.notice = undefined; state.loadFailed = false; }
      } catch (error) {
        ztoolkit.log("[section] reading Raw and Canvas files failed", error);
        state.loadFailed = true;
        state.notice = t("load-failed", "Could not read the Raw and Canvas files: { $error }", { error: message(error) });
      }
    }
    if (this.states.get(body) !== state || generation !== state.generation) { return; }
    // Unchanged files leave the section as it is: a rebuild would flash and reset its scroll.
    if (!force && state.drawn === this.drawnKey(state)) { return; }
    this.draw(body);
  }

  /** Everything a draw depends on besides the item and local toggles. */
  private drawnKey(state: SectionState): string {
    return `${paperLinks.index.revision}|${this.loaded}|${state.notice ?? ""}`;
  }

  /** The files may have changed outside Zotero: the next load checks them, starting with the shown sections. */
  private filesMayHaveChanged(): void {
    this.lastRefresh = 0;
    for (const [body, state] of this.states) {
      if (state.item) { void this.load(body); }
    }
  }

  private drawAll(): void {
    for (const body of this.states.keys()) { this.draw(body); }
  }

  /** Redraw every section showing `item`, in any window. */
  private drawItem(item: Zotero.Item): void {
    for (const [body, state] of this.states) {
      if (state.item?.id === item.id) { this.draw(body); }
    }
  }

  private draw(body: HTMLElement): void {
    const state = this.states.get(body);
    const item = state?.item;
    if (!state) { return; }
    if (!item || item.deleted) {
      body.replaceChildren();
      state.summary?.("");
      return;
    }
    const doc = body.ownerDocument;
    this.addStyle(doc);
    const root = create(doc, "div", CLASS);
    root.append(this.toolbar(body, state, item));
    if (state.notice) { root.append(create(doc, "div", `${CLASS}__notice`, state.notice)); }

    const reference = { libraryID: item.libraryID, itemKey: String(item.key) };
    const forward = forwardRows(paperLinks.index.references(reference));
    const backward = backwardRows(paperLinks.index.citations(reference), vaultMentions.index.citations(reference));
    root.append(
      this.list(body, state, "forward", forward),
      this.list(body, state, "backward", backward),
    );
    body.replaceChildren(root);
    state.drawn = this.drawnKey(state);
    state.summary?.(sectionSummary(forward.length, backward.length));
  }

  // ------------------------------------------------------------------ toolbar

  private toolbar(body: HTMLElement, state: SectionState, item: Zotero.Item): HTMLElement {
    const doc = body.ownerDocument;
    const bar = create(doc, "div", `${CLASS}__toolbar`);
    let files = { hasPDF: false, hasRaw: false, hasCanvas: false };
    try {
      files = attachmentSummary(item);
    } catch (error) {
      ztoolkit.log("[section] reading attachments failed", error);
    }
    const key = scoped(item);
    const actions = fileActions(files, { converting: this.converting.has(key), creating: this.creating.has(key) });
    const shift = t("shift-hint", "Shift-click to open it with Zotero instead");

    switch (actions.raw) {
      case "open":
        bar.append(this.button(doc, "Raw", `${t("open-raw-hint", "Open the Raw in Obsidian")}\n${shift}`,
          (event) => { void this.openRaw(body, state, item, event.shiftKey); }, "raw"));
        break;
      case "convert":
        bar.append(this.button(doc, t("convert", "Convert"),
          t("convert-hint", "Convert the PDF into a Raw with the default template ({ $template })", { template: defaultTemplateId() }),
          () => { void this.convert(body, state, item); }, "raw"));
        break;
      case "converting":
        bar.append(this.button(doc, t("converting", "Converting…"),
          t("converting-hint", "The conversion is running; the UniZero Panel shows its progress"), () => {}, "raw", true));
        break;
      case "none":
        break;
    }
    switch (actions.canvas) {
      case "open":
        bar.append(this.button(doc, "Canvas", `${t("open-canvas-hint", "Open the Canvas in Obsidian")}\n${shift}`,
          (event) => { void this.openCanvas(body, state, item, event.shiftKey); }, "canvas"));
        break;
      case "create":
        bar.append(this.button(doc, "+ Canvas", t("create-canvas-hint", "Create an empty Canvas for this paper and open it in Obsidian"),
          (event) => { void this.openCanvas(body, state, item, event.shiftKey); }, "canvas"));
        break;
      case "creating":
        bar.append(this.button(doc, "+ Canvas", t("creating-hint", "Creating the Canvas…"), () => {}, "canvas", true));
        break;
    }
    bar.append(create(doc, "span", `${CLASS}__spacer`));
    bar.append(this.button(doc, "Uniconnection", t("uniconnection-hint", "Open this paper's page in Uniconnection"), () => {
      const win = body.ownerDocument.defaultView;
      if (win) { this.deps.openPaper(win, item); }
    }));
    bar.append(this.button(doc, "↻", t("refresh-hint", "Read the Raw and Canvas files again"), () => {
      state.notice = undefined;
      state.loadFailed = false;
      void this.load(body, true);
    }));
    return bar;
  }

  private button(
    doc: Document,
    label: string,
    title: string,
    run: (event: MouseEvent) => void,
    target?: string,
    disabled = false,
  ): HTMLElement {
    const element = create(doc, "span", `${CLASS}__button`, label);
    element.setAttribute("role", "button");
    element.title = title;
    if (target) { element.dataset.target = target; }
    if (disabled) {
      element.setAttribute("aria-disabled", "true");
      element.classList.add("is-disabled");
    }
    element.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!disabled) { run(event as MouseEvent); }
    });
    element.addEventListener("dblclick", (event) => event.stopPropagation());
    return element;
  }

  private async openRaw(body: HTMLElement, state: SectionState, item: Zotero.Item, inZotero: boolean): Promise<void> {
    const raw = rawAttachment(item);
    if (!raw) { return; }
    await this.openFile(body, state, item, raw, "raw", inZotero);
  }

  private async openCanvas(body: HTMLElement, state: SectionState, item: Zotero.Item, inZotero: boolean): Promise<void> {
    let canvas = canvasAttachment(item);
    if (!canvas) {
      const key = scoped(item);
      this.creating.add(key);
      this.drawItem(item);
      try {
        canvas = (await ensureCanvasAttachment(item)).attachment;
      } catch (error) {
        this.fail(body, state, "canvas", error);
        return;
      } finally {
        this.creating.delete(key);
        this.drawItem(item);
      }
    }
    await this.openFile(body, state, item, canvas, "canvas", inZotero);
  }

  /** In Obsidian, which finds the file through the bridge; or with Zotero's handler. */
  private async openFile(
    body: HTMLElement,
    state: SectionState,
    item: Zotero.Item,
    attachment: Zotero.Item,
    purpose: "raw" | "canvas",
    inZotero: boolean,
  ): Promise<void> {
    try {
      if (inZotero) {
        await (body.ownerDocument.defaultView as any)?.ZoteroPane?.viewAttachment(attachment.id);
        return;
      }
      this.openSource(
        { libraryID: item.libraryID, itemKey: String(item.key), attachmentKey: String(attachment.key), purpose },
        {},
      );
    } catch (error) {
      this.fail(body, state, purpose, error);
    }
  }

  private async convert(body: HTMLElement, state: SectionState, item: Zotero.Item): Promise<void> {
    const win = body.ownerDocument.defaultView;
    if (!win) { return; }
    const key = scoped(item);
    if (this.converting.has(key)) { return; }
    this.converting.add(key);
    this.drawItem(item);
    try {
      // Opens the runtime panel, which tracks the job; resolves once it is over.
      await convertItems(win, [item], defaultTemplateId());
    } catch (error) {
      noteConversionFailure(message(error));
    } finally {
      this.converting.delete(key);
      this.drawItem(item);
    }
    // A new Raw brings links of its own.
    this.filesMayHaveChanged();
  }

  /** A paper's Raw or Canvas in Obsidian, at a line or card when given. The Vault is the one that reported last. */
  private openSource(source: SectionSource, position: { line?: number; nodeId?: string }): void {
    launchObsidianURL(obsidianSourceURL(source, position, vaultMentions.index.lastReporter()?.vaultName));
  }

  private fail(body: HTMLElement, state: SectionState, what: string, error: unknown): void {
    ztoolkit.log(`[section] opening ${what} failed`, error);
    state.notice = t("open-failed", "Could not open it: { $error }", { error: message(error) });
    this.draw(body);
  }

  // ------------------------------------------------------------------ lists

  private list(body: HTMLElement, state: SectionState, kind: ListKind, rows: SectionRow[]): HTMLElement {
    const doc = body.ownerDocument;
    const section = create(doc, "div", `${CLASS}__list`);
    const heading = create(doc, "div", `${CLASS}__heading`, kind === "forward"
      ? `${t("forward", "Forward links")} · ${rows.length}`
      : `${t("backward", "Backward links")} · ${rows.length}`);
    heading.title = kind === "forward"
      ? t("forward-hint", "Papers this paper's Raw or Canvas links to")
      : t("backward-hint", "Papers whose Raw or Canvas links to this one, and Vault notes that do");
    section.append(heading);
    // An empty list is just its heading's `· 0`; only the first read says it is still reading.
    if (!rows.length && !this.loaded && !state.loadFailed) {
      section.append(create(doc, "div", `${CLASS}__empty`, t("loading", "Reading Raw and Canvas files…")));
    }
    for (const row of rows) {
      section.append(row.kind === "paper" ? this.paperRow(body, state, kind, row) : this.noteRow(body, state, row));
    }
    return section;
  }

  private paperRow(
    body: HTMLElement,
    state: SectionState,
    kind: ListKind,
    row: Extract<SectionRow, { kind: "paper" }>,
  ): HTMLElement {
    const doc = body.ownerDocument;
    const other = itemOf(row.libraryID, row.itemKey);
    const openKey = `${kind}|${row.key}`;
    const element = create(doc, "div", `${CLASS}__row`);
    const line = create(doc, "div", `${CLASS}__row-line`);
    line.setAttribute("role", "button");
    const twisty = create(doc, "span", `${CLASS}__twisty`, "▸");
    const text = create(doc, "span", `${CLASS}__row-text`);
    if (other) {
      const hit = libraryHit(other);
      const credit = paperCredit(hit);
      if (credit) { text.append(create(doc, "strong", undefined, credit), " "); }
      text.append(hit.title || other.key);
      if (other.libraryID !== state.item?.libraryID) {
        text.append(create(doc, "span", `${CLASS}__muted`, ` · ${Zotero.Libraries.getName(other.libraryID)}`));
      }
      line.title = `${hit.title}\n${t("row-hint", "Click to show the passages, double-click to open its page in Uniconnection")}`;
    } else {
      element.classList.add("is-missing");
      text.textContent = `${t("missing", "Not in the library")} (${row.key})`;
    }
    line.append(twisty, text, create(doc, "span", `${CLASS}__count`, `❝ ${row.count}`));
    const passages = create(doc, "div", `${CLASS}__passages`);
    // Built on first open: a much-cited paper has many passages, and every redraw rebuilds the rows.
    let built = false;
    const setOpen = (open: boolean) => {
      if (open && !built) {
        built = true;
        for (const each of row.passages) { passages.append(this.passage(body, state, each)); }
      }
      passages.hidden = !open;
      twisty.textContent = open ? "▾" : "▸";
      element.classList.toggle("is-open", open);
    };
    setOpen(state.open.has(openKey));
    line.addEventListener("click", () => {
      const open = !state.open.has(openKey);
      if (open) { state.open.add(openKey); } else { state.open.delete(openKey); }
      setOpen(open);
    });
    line.addEventListener("dblclick", () => {
      const win = body.ownerDocument.defaultView;
      if (other && win) { this.deps.openPaper(win, other); }
    });
    element.append(line, passages);
    return element;
  }

  /** A Vault note: its name and how many mentions; clicking opens it at the first. */
  private noteRow(body: HTMLElement, state: SectionState, row: Extract<SectionRow, { kind: "note" }>): HTMLElement {
    const doc = body.ownerDocument;
    const element = create(doc, "div", `${CLASS}__row ${CLASS}__note`);
    const line = create(doc, "div", `${CLASS}__row-line`);
    line.setAttribute("role", "button");
    const folder = row.note.path.includes("/") ? row.note.path.slice(0, row.note.path.lastIndexOf("/")) : "";
    const text = create(doc, "span", `${CLASS}__row-text`);
    text.append(
      create(doc, "span", `${CLASS}__twisty`, row.note.format === "canvas" ? "▦" : "✎"),
      create(doc, "strong", undefined, row.note.title),
      create(doc, "span", `${CLASS}__muted`, ` · ${row.note.vaultName}${folder ? ` / ${folder}` : ""}`),
    );
    line.title = `${t("open-note-hint", "Open { $note } in Obsidian", { note: row.note.title })}\n${row.note.vaultName}: ${row.note.path}`;
    line.append(text, create(doc, "span", `${CLASS}__count`, `❝ ${row.count}`));
    line.addEventListener("click", () => {
      try {
        launchObsidianURL(obsidianNoteURL(row.note, row.line, row.nodeId));
      } catch (error) {
        this.fail(body, state, "note", error);
      }
    });
    element.append(line);
    return element;
  }

  /** One evidence unit: its text, its PDF anchors, and the Raw or Canvas it is in. */
  private passage(body: HTMLElement, state: SectionState, passage: SectionPassage): HTMLElement {
    const doc = body.ownerDocument;
    const element = create(doc, "div", `${CLASS}__passage`);
    element.append(create(doc, "div", `${CLASS}__quote`, passage.text || "…"));
    const buttons = create(doc, "div", `${CLASS}__passage-actions`);
    passage.pdf.forEach((url, index) => {
      const page = pdfAnchorPage(url);
      const label = page ? `PDF p. ${page}` : passage.pdf.length > 1 ? `PDF ${index + 1}` : "PDF";
      buttons.append(this.button(doc, label, t("open-anchor-hint", "Open the PDF at this passage"), () => {
        void openPdfAnchor(url).then((opened) => {
          if (opened) { return; }
          state.notice = t("anchor-missing", "That PDF or annotation is not in the library.");
          this.draw(body);
        }).catch((error) => this.fail(body, state, "pdf", error));
      }, "pdf"));
    });
    const { purpose } = passage.source;
    const hint = purpose === "canvas"
      ? t("open-mention-canvas-hint", "Open the Canvas in Obsidian at the card holding this passage")
      : t("open-mention-raw-hint", "Open the Raw in Obsidian at this passage (line { $line })", { line: passage.line + 1 });
    buttons.append(this.button(doc, purpose === "canvas" ? "Canvas" : "Raw", hint, () => {
      try {
        this.openSource(passage.source, { line: passage.line, nodeId: passage.nodeId });
      } catch (error) {
        this.fail(body, state, purpose, error);
      }
    }, purpose));
    element.append(buttons);
    return element;
  }
}

const SECTION_CSS = `
  .${CLASS} { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
  .${CLASS}__toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
  .${CLASS}__spacer { flex: 1; }
  .${CLASS}__button {
    padding: 1px 8px;
    border-radius: 4px;
    border: 1px solid var(--material-border, rgb(128 128 128 / 30%));
    font-size: 0.9em;
    line-height: 1.6;
    cursor: pointer;
    user-select: none;
    white-space: nowrap;
  }
  .${CLASS}__button:hover { background: var(--fill-quinary, rgb(128 128 128 / 15%)); }
  .${CLASS}__button.is-disabled { opacity: .55; cursor: default; }
  .${CLASS}__button.is-disabled:hover { background: none; }
  .${CLASS}__button[data-target="raw"] { border-color: color-mix(in srgb, var(--accent-blue, #4072e5) 55%, transparent); }
  .${CLASS}__button[data-target="canvas"] { border-color: color-mix(in srgb, var(--accent-purple, #a28ae5) 60%, transparent); }
  .${CLASS}__button[data-target="pdf"] { border-color: color-mix(in srgb, var(--accent-red, #db2c3a) 50%, transparent); }
  .${CLASS}__notice {
    padding: 4px 6px;
    border-radius: 4px;
    background: color-mix(in srgb, var(--accent-yellow, #faa700) 18%, transparent);
    font-size: 0.9em;
  }
  .${CLASS}__list { display: flex; flex-direction: column; min-width: 0; }
  .${CLASS}__heading { font-weight: 600; margin-bottom: 2px; }
  .${CLASS}__empty { opacity: .65; font-size: 0.9em; }
  .${CLASS}__row { min-width: 0; }
  .${CLASS}__row-line {
    display: flex;
    align-items: baseline;
    gap: 4px;
    padding: 2px 4px;
    border-radius: 4px;
    cursor: pointer;
    min-width: 0;
  }
  .${CLASS}__row-line:hover { background: var(--fill-quinary, rgb(128 128 128 / 12%)); }
  .${CLASS}__twisty { flex: none; width: 1em; opacity: .6; }
  .${CLASS}__row-text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .${CLASS}__row.is-open .${CLASS}__row-text { white-space: normal; }
  .${CLASS}__row.is-missing .${CLASS}__row-text { opacity: .6; font-style: italic; }
  .${CLASS}__muted { opacity: .6; font-weight: normal; }
  .${CLASS}__count { flex: none; opacity: .7; font-size: 0.9em; }
  .${CLASS}__passages { margin: 2px 0 6px 1.4em; display: flex; flex-direction: column; gap: 6px; }
  .${CLASS}__passage {
    padding-inline-start: 6px;
    border-inline-start: 2px solid var(--material-border, rgb(128 128 128 / 30%));
  }
  .${CLASS}__quote { font-size: 0.9em; white-space: pre-wrap; overflow-wrap: anywhere; }
  .${CLASS}__passage-actions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 2px; }
  .${CLASS}__passage-actions .${CLASS}__button { font-size: 0.8em; padding: 0 6px; }
`;
