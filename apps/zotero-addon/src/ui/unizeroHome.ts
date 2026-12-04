/**
 * Uniconnection: paper-to-paper relations, as a tab of the main window opened from a
 * button on the items toolbar (docs/UNICONNECTION.md §4.1). Relations are the
 * `unizero://paper/…` links written in papers' Raw and Canvas
 * (src/zotero/paperLinkSources.ts); the tab reads those files when it opens or reloads.
 *
 * The tab is one surface, the project canvas (src/ui/projectCanvas.ts): its list is
 * the header's library / collection scope, and papers the user places on it show the
 * same Raw / Canvas links, plus citations from cached References, when selected.
 *
 * A paper's page shows in the canvas's drawer (the item menu's "Open in Uniconnection"
 * opens it there too): References (what this paper's Raw and Canvas mention) and
 * Citations (whose Raw and Canvas, and which Vault notes, mention it), each partner
 * with its mentions: the paragraph's text, a PDF button for each `zotero://open-pdf`
 * link in that paragraph, and the Raw or Canvas holding it, which opens in Obsidian at
 * the line or card holding the mention (`obsidian://unizero`). A Vault note shows only
 * its name (from the snapshot the plugin sends, src/zotero/vaultMentionStore.ts);
 * clicking it opens the note in Obsidian at its first mention. The page's title row
 * carries Fetch References, which asks the providers for the paper's References (as
 * the canvas's own Fetch buttons do): the canvas's dashed lines come from saved ones.
 *
 * Everything else is read locally (Zotero, the files). The writes are the Canvas
 * button on a paper without one, which creates it, empty, Fetch References, which
 * saves what the providers return, and the user's own project canvas files.
 *
 * Host traps:
 * - Zotero saves its open tabs and restores them at startup by type; a type it has
 *   no hook for stops the restore there. So each window's `Zotero_Tabs.getState` is
 *   wrapped to leave the tab out of the saved session (unwrapped on unload), and where
 *   the tab-hook table exists it registers hooks that drop a stray saved tab.
 * - Zotero moves a tab to another window only through its type's `moveToNewWindow`
 *   (dragged out, or the tab menu) and `transfer` (dropped on another window's tab bar)
 *   hooks. Both carry the scope, the canvas and the drawer's paper; `restoreState` opens
 *   a tab only for that moved state, and a new window opens it once the add-on registers
 *   there. A state from a build that had an Overview (`mode: "overview"`) opens the
 *   canvas.
 * - Tab types are split on "-" by Zotero, so the type has none. The internal type
 *   stays `unizeroHome` (renaming it would orphan saved state; AGENTS.md "Stable state").
 * - Zotero 9+ can hold several library views per window, each with its own items
 *   toolbar; buttons are added to every toolbar found, again whenever a tab opens.
 */

import { config } from "../../package.json";
import type { LiteratureSnapshot } from "../modules/literatureRelations";
import { scopedKey as scopedKeyOf, type MentionGroup, type PaperMention } from "../modules/paperLinkIndex";
import { paperLinks, type PaperLinkRefresh } from "../zotero/paperLinkSources";
import type { VaultMention, VaultNoteGroup } from "../modules/vaultMentionIndex";
import { vaultMentions } from "../zotero/vaultMentionStore";
import { sqlTime } from "../zotero/uniConnectionActivity";
import { openPdfAnchor } from "../zotero/pdfAnchors";
import { launchObsidianURL } from "../zotero/obsidianLaunch";
import { canvasAttachment, ensureCanvasAttachment } from "../zotero/canvasAdapter";
import { attachmentSummary, pdfAttachment, rawAttachment } from "../zotero/literatureCollectionAdapter";
import { libraryHit } from "../zotero/librarySearch";
import { pdfAnchorPage } from "@unizero/links";
import { PROJECT_CANVAS_CSS, ProjectCanvas } from "./projectCanvas";
import type { CanvasPair } from "../projects/projectCanvasModel";
import {
  obsidianSourceURL,
  obsidianNoteURL,
  paperCredit,
  type HomeMention,
  type HomeNote,
  type HomePaper,
} from "./unizeroHomeModel";
import { create, localizer } from "./xhtml";

const t = localizer("home");

const TAB_TYPE = `${config.addonRef}Home`;
const BUTTON_CLASS = `${config.addonRef}-home-button`;
const STYLE_ID = `${config.addonRef}-home-style`;
const CLASS = "unizero-home";
const RELOAD_DELAY_MS = 1500;

type OpenTarget = "pdf" | "raw" | "canvas" | "library";

/** One paper's page; kept while the user moves between related papers. */
interface PaperPage {
  scopedKey: string;
  /** Fetch References is asking the providers. */
  fetching: boolean;
  /** Where the page shows; moving to a related paper stays there. */
  slot: PageSlot;
  /** References / Citations groups (`kind|key`) the user folded the other way from the slot's default. */
  toggled: Set<string>;
}

/** Where paper pages show: the project canvas's drawer. */
interface PageSlot {
  element: HTMLElement;
  /** The project canvas's drawer (the only slot): the canvas stays on show and closes it itself. */
  drawer: boolean;
  /** The page on show, and the pages behind it (Back). */
  page?: PaperPage;
  history: PaperPage[];
  /** The drawer: the paper whose node the canvas's pointer last came onto; its groups show unfolded. */
  peek?: string;
  /** The canvas's controls for the page's title row (the paper's colour, or adding it). */
  tools?: (scopedKey: string) => HTMLElement | undefined;
}

interface HomeView {
  win: Window;
  tabID: string;
  root: HTMLElement;
  libraryID: number;
  /** Empty: the whole library. */
  collectionKey: string;
  subcollections: boolean;
  /** Papers in scope (the status line's count). */
  paperCount: number;
  /** The last file read: how many notes could not be read. */
  refresh?: PaperLinkRefresh;
  /** Papers as the last load found them, each looked up once. */
  summary?: (key: string) => HomePaper | undefined;
  /** The project canvas, the tab's surface. */
  canvas?: ProjectCanvas;
  /** Papers in scope, and the Raw / Canvas links between papers, as the last load found them. */
  scopePapers: HomePaper[];
  links: CanvasPair[];
  /** The paper page in the project canvas's drawer, while it is open. */
  drawer?: PageSlot;
  loading: boolean;
  error?: string;
  generation: number;
  /** Library data changed while the tab was in the background. */
  stale: boolean;
  ui: {
    library: HTMLSelectElement;
    collection: HTMLSelectElement;
    subcollections: HTMLInputElement;
    status: HTMLElement;
    surface: HTMLElement;
  };
}

/** What a tab moved to another window carries there: its scope, canvas and drawer's paper. */
interface MovedState {
  moved: true;
  libraryID: number;
  collectionKey: string;
  subcollections: boolean;
  /** Always "canvas" now; builds with an Overview also wrote "overview", which opens the canvas. */
  mode?: string;
  /** The project canvas on show. */
  canvas?: string;
  /** The paper in the drawer. */
  paper?: string;
}

interface WindowHooks {
  getState?: (...args: unknown[]) => unknown;
  wrapped?: (...args: unknown[]) => unknown;
  hookActions: string[];
}

/** The providers' References, through the add-on's data plane (modules/views.ts). */
export interface UnizeroHomeDeps {
  /** Saved References; never touches the network. */
  cachedReferences(item: Zotero.Item): Promise<LiteratureSnapshot | undefined>;
  /** Asks the providers; only on an explicit click. `refresh` asks again when some are saved. */
  fetchReferences(item: Zotero.Item, refresh: boolean): Promise<LiteratureSnapshot>;
}

function option(doc: Document, value: string, label: string): HTMLOptionElement {
  const element = create(doc, "option", undefined, label);
  element.value = value;
  return element;
}

function itemOf(key: string): Zotero.Item | undefined {
  const separator = key.indexOf(":");
  const item = Zotero.Items.getByLibraryAndKey(Number(key.slice(0, separator)), key.slice(separator + 1)) as
    Zotero.Item | false;
  return item && !item.deleted ? item : undefined;
}

/** The libraries Uniconnection offers: the user library and groups (not feeds). */
function homeLibraries(): Array<{ libraryID: number; name: string }> {
  return (Zotero.Libraries.getAll() as any[])
    .filter((each) => each.libraryType === "user" || each.libraryType === "group");
}

function paperOf(item: Zotero.Item): HomePaper {
  return {
    ...libraryHit(item),
    dateAdded: sqlTime((item as any).dateAdded),
    dateModified: sqlTime((item as any).dateModified),
    venue: String(item.getField("publicationTitle") || ""),
  };
}

function summaryOf(key: string): HomePaper | undefined {
  const item = itemOf(key);
  return item?.isRegularItem() ? paperOf(item) : undefined;
}

type Summaries = (key: string) => HomePaper | undefined;

/** summaryOf, looked up once per paper: one load asks for the same paper many times. */
function cachedSummaries(): Summaries {
  const known = new Map<string, HomePaper | undefined>();
  return (key) => {
    if (!known.has(key)) { known.set(key, summaryOf(key)); }
    return known.get(key);
  };
}

function homeMention(mention: PaperMention): HomeMention {
  return {
    attachmentKey: mention.source.attachmentKey,
    purpose: mention.source.purpose,
    line: mention.line,
    ...(mention.nodeId !== undefined ? { nodeId: mention.nodeId } : {}),
    text: mention.text,
    pdf: mention.pdf,
    ...(mention.time !== undefined ? { time: mention.time } : {}),
  };
}

function vaultHomeMention(mention: VaultMention): HomeMention {
  return {
    purpose: "vault",
    note: mention.note,
    line: mention.line,
    ...(mention.nodeId !== undefined ? { nodeId: mention.nodeId } : {}),
    text: mention.text,
    pdf: mention.pdf,
    ...(mention.time !== undefined ? { time: mention.time } : {}),
  };
}

function syncedAgo(time: number): string {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) { return t("just-now", "just now"); }
  if (minutes < 60) { return t("minutes-ago", "{ $count } min ago", { count: minutes }); }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) { return t("hours-ago", "{ $count } h ago", { count: hours }); }
  return relativeTime(time);
}

/** Paper-to-paper Raw / Canvas links, once per pair. */
function linkPairs(mentions: PaperMention[]): CanvasPair[] {
  const pairs = new Map<string, CanvasPair>();
  for (const mention of mentions) {
    const citing = scopedKeyOf(mention.citing), cited = scopedKeyOf(mention.cited);
    pairs.set(`${citing}|${cited}`, { citing, cited });
  }
  return [...pairs.values()];
}

function relativeTime(time: number): string {
  const days = Math.floor((Date.now() - time) / 86_400_000);
  if (days <= 0) { return t("today", "today"); }
  if (days < 30) { return t("days-ago", "{ $count } d ago", { count: days }); }
  return new Date(time).toISOString().slice(0, 10);
}

function emptyPage(scopedKey: string, slot: PageSlot): PaperPage {
  return { scopedKey, fetching: false, slot, toggled: new Set() };
}

export class UnizeroHome {
  private readonly views = new Map<Window, HomeView>();
  private readonly hooks = new Map<Window, WindowHooks>();
  /** Windows opened for a torn-off tab, and the state to open it with once they register. */
  private readonly pendingMoves = new Map<Window, MovedState>();
  private observerID?: string;
  private reloadTimer?: ReturnType<typeof setTimeout>;
  private unsubscribeVault?: () => void;

  public constructor(private readonly deps: UnizeroHomeDeps) {}

  /** Per main window: toolbar buttons, stylesheet, and the session guard. */
  public register(win: Window): void {
    if (this.hooks.has(win)) { return; }
    this.addStyle(win.document);
    this.guardSession(win);
    this.addButtons(win);
    this.observe();
    const moved = this.pendingMoves.get(win);
    if (moved) {
      this.pendingMoves.delete(win);
      // A tab that fails to reopen must not fail the window's registration.
      try {
        this.open(win, { state: moved });
      } catch (error) {
        ztoolkit.log("[uniconnection] reopening a moved tab failed", error);
      }
    }
  }

  public unregister(win: Window): void {
    this.close(win);
    for (const button of Array.from(win.document.querySelectorAll(`.${BUTTON_CLASS}`))) { button.remove(); }
    win.document.getElementById(STYLE_ID)?.remove();
    this.releaseSession(win);
    if (!this.hooks.size && !this.views.size) { this.unobserve(); }
  }

  public shutdown(): void {
    for (const win of [...this.hooks.keys(), ...this.views.keys()]) { this.unregister(win); }
    this.pendingMoves.clear();
    this.unobserve();
  }

  /**
   * Open Uniconnection in `win`, or switch to its tab; `state` comes from a tab moved
   * here from another window. Returns the tab's id.
   */
  public open(win: Window, options: { index?: number; state?: MovedState } = {}): string | undefined {
    const tabs = (win as any).Zotero_Tabs;
    if (!tabs?.add) { return undefined; }
    const existing = this.views.get(win);
    if (existing) {
      tabs.select(existing.tabID);
      if (options.state) { this.applyMoved(existing, options.state); } else { this.reshow(existing); }
      return existing.tabID;
    }
    const { id, container } = tabs.add({
      type: TAB_TYPE,
      title: t("title", "Uniconnection"),
      data: {},
      select: true,
      ...(options.index !== undefined ? { index: options.index } : {}),
      onClose: () => this.forget(win),
    });
    const view = this.mount(win, id, container as HTMLElement);
    this.views.set(win, view);
    if (options.state) { this.applyMoved(view, options.state); } else { void this.load(view); }
    return id;
  }

  /**
   * Open Uniconnection with `item`'s paper page in the canvas's drawer (the item context
   * menu, the item pane): its node selected when it is on the canvas, alone otherwise.
   */
  public openPaper(win: Window, item: Zotero.Item): void {
    const paper = item.isRegularItem() ? item : item.parentItem;
    if (!paper || paper.deleted) { return; }
    this.open(win);
    this.views.get(win)?.canvas?.showPaper(`${paper.libraryID}:${paper.key}`);
  }

  // ------------------------------------------------------------------ host

  private close(win: Window, options?: { skipHistory: boolean; skipFocus: boolean }): void {
    const view = this.views.get(win);
    if (!view) { return; }
    this.forget(win);
    try { (win as any).Zotero_Tabs?.close?.(view.tabID, options); } catch { /* window closing */ }
  }

  /** The state a moved tab takes to its new window. */
  private movedState(view: HomeView): MovedState {
    return {
      moved: true,
      libraryID: view.libraryID,
      collectionKey: view.collectionKey,
      subcollections: view.subcollections,
      mode: "canvas",
      ...(view.canvas?.canvasID ? { canvas: view.canvas.canvasID } : {}),
      ...(view.canvas?.drawerPaper ? { paper: view.canvas.drawerPaper } : {}),
    };
  }

  private applyMoved(view: HomeView, state: MovedState): void {
    view.libraryID = Number(state.libraryID) || Zotero.Libraries.userLibraryID;
    view.collectionKey = String(state.collectionKey || "");
    view.subcollections = Boolean(state.subcollections);
    // `mode` is not read: the canvas is the only surface, whatever an older build wrote.
    void this.load(view);
    if (state.canvas) { view.canvas?.openCanvas(String(state.canvas)); }
    if (state.paper) { view.canvas?.showPaper(String(state.paper)); }
  }

  /**
   * Drag the tab out of the window (or "Move to New Window"): close it here and open it
   * in a new window once the add-on registers there.
   */
  private moveToNewWindow(win: Window, geometry?: unknown): void {
    const view = this.views.get(win);
    const openMainWindow = (Zotero as any).openMainWindow as ((args?: unknown) => Window | null) | undefined;
    if (!view || typeof openMainWindow !== "function") { return; }
    const state = this.movedState(view);
    // A moved tab isn't reopenable here, and the window it goes to takes focus.
    this.close(win, { skipHistory: true, skipFocus: true });
    const target = openMainWindow.call(Zotero, geometry ? { geometry } : undefined);
    if (target) { this.pendingMoves.set(target, state); }
  }

  private forget(win: Window): void {
    const view = this.views.get(win);
    if (!view) { return; }
    view.generation += 1;
    view.canvas?.destroy();
    view.canvas = undefined;
    this.views.delete(win);
  }

  /** Keep the tab out of the saved session; see the header. */
  private guardSession(win: Window): void {
    const tabs = (win as any).Zotero_Tabs;
    const record: WindowHooks = { hookActions: [] };
    if (typeof tabs?.getState === "function") {
      const getState = tabs.getState as (...args: unknown[]) => unknown;
      const wrapped = function (this: unknown, ...args: unknown[]) {
        const state = getState.apply(this, args);
        return Array.isArray(state)
          ? state.filter((tab: { type?: string }) => !String(tab?.type || "").startsWith(TAB_TYPE))
          : state;
      };
      tabs.getState = wrapped;
      record.getState = getState;
      record.wrapped = wrapped;
    }
    const table = tabs?.tabHooks as Record<string, Record<string, unknown>> | undefined;
    if (table && typeof table === "object") {
      const drop = {
        // A saved tab (from an older build, or a crash) is skipped, not restored; a tab
        // moved here from another window (see `transfer`) is opened with its state.
        restoreState: async (tab: { data?: Partial<MovedState> } | undefined, index?: number) => {
          if (!tab?.data?.moved) { return {}; }
          const id = this.open(win, { index, state: tab.data as MovedState });
          return id ? { id } : {};
        },
        // Reopening a closed tab opens a fresh one.
        undoClose: async () => { this.open(win); },
        // Dropped on another window's tab bar: what that window's restoreState opens.
        transfer: (tab: { title?: string }) => {
          const view = this.views.get(win);
          return {
            type: TAB_TYPE,
            title: tab?.title || t("title", "Uniconnection"),
            data: view ? this.movedState(view) : { moved: true },
          };
        },
        // Dragged out of the window, or "Move to New Window".
        moveToNewWindow: async (_tab: unknown, _index: unknown, options?: { geometry?: unknown }) => {
          this.moveToNewWindow(win, options?.geometry);
        },
      } as Record<string, unknown>;
      for (const [action, hook] of Object.entries(drop)) {
        table[action] ||= {};
        if (!table[action][TAB_TYPE]) {
          table[action][TAB_TYPE] = hook;
          record.hookActions.push(action);
        }
      }
    }
    this.hooks.set(win, record);
  }

  private releaseSession(win: Window): void {
    const record = this.hooks.get(win);
    if (!record) { return; }
    const tabs = (win as any).Zotero_Tabs;
    if (tabs && record.getState && tabs.getState === record.wrapped) { tabs.getState = record.getState; }
    for (const action of record.hookActions) { delete tabs?.tabHooks?.[action]?.[TAB_TYPE]; }
    this.hooks.delete(win);
  }

  private addButtons(win: Window): void {
    const doc = win.document;
    const toolbars = doc.querySelectorAll("#zotero-items-toolbar, .zotero-items-toolbar");
    for (const toolbar of Array.from(new Set(Array.from(toolbars)))) {
      if (toolbar.querySelector(`.${BUTTON_CLASS}`)) { continue; }
      const button = (doc as any).createXULElement("toolbarbutton") as Element;
      button.setAttribute("class", `zotero-tb-button ${BUTTON_CLASS}`);
      button.setAttribute("tooltiptext", t("button", "Open Uniconnection"));
      button.setAttribute("tabindex", "-1");
      button.addEventListener("command", () => this.open(win));
      const spacer = Array.from(toolbar.children).find((child) =>
        child.localName === "spacer" && child.getAttribute("flex"));
      toolbar.insertBefore(button, spacer || null);
    }
  }

  private addStyle(doc: Document): void {
    if (doc.getElementById(STYLE_ID)) { return; }
    const style = create(doc, "style");
    style.id = STYLE_ID;
    style.textContent = HOME_CSS + PROJECT_CANVAS_CSS;
    doc.documentElement.appendChild(style);
  }

  /**
   * The tab is shown again: re-read it. Obsidian edits Raw and Canvas files without
   * telling Zotero, and unchanged files are skipped, so this is cheap. A load already
   * under way for the current state is not restarted.
   */
  private reshow(view: HomeView): void {
    if (view.loading && !view.stale) { return; }
    void this.load(view);
  }

  /** Reload visible tabs after a burst of changes; hidden ones reload when shown. */
  private scheduleReload(): void {
    if (!this.views.size) { return; }
    if (this.reloadTimer) { clearTimeout(this.reloadTimer); }
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = undefined;
      for (const view of this.views.values()) {
        if (this.visible(view)) { void this.load(view); } else { view.stale = true; }
      }
    }, RELOAD_DELAY_MS);
  }

  /**
   * Library, collection and tag changes and a new Vault snapshot from Obsidian reload
   * a visible tab; tab events add toolbar buttons, and selecting the tab re-reads it.
   */
  private observe(): void {
    if (this.observerID) { return; }
    this.unsubscribeVault = vaultMentions.subscribe(() => this.scheduleReload());
    this.observerID = Zotero.Notifier.registerObserver({
      notify: async (event: string, type: string, ids: unknown[]) => {
        if (type === "tab") {
          for (const win of this.hooks.keys()) { this.addButtons(win); }
          if (event === "select") {
            for (const view of this.views.values()) {
              if (ids.includes(view.tabID)) { this.reshow(view); }
            }
          }
          return;
        }
        this.scheduleReload();
      },
    }, ["item", "item-tag", "collection", "collection-item", "tab"], `${config.addonRef}-home`);
  }

  private unobserve(): void {
    this.unsubscribeVault?.();
    this.unsubscribeVault = undefined;
    if (this.reloadTimer) { clearTimeout(this.reloadTimer); }
    this.reloadTimer = undefined;
    if (this.observerID) { Zotero.Notifier.unregisterObserver(this.observerID); }
    this.observerID = undefined;
  }

  private visible(view: HomeView): boolean {
    return (view.win as any).Zotero_Tabs?.selectedID === view.tabID;
  }

  private live(view: HomeView): boolean {
    return this.views.get(view.win) === view && view.root.isConnected;
  }

  // ------------------------------------------------------------------ view

  private mount(win: Window, tabID: string, container: HTMLElement): HomeView {
    const doc = win.document;
    const pane = (win as any).ZoteroPane;
    let libraryID = Zotero.Libraries.userLibraryID;
    let collectionKey = "";
    try {
      libraryID = pane?.getSelectedLibraryID?.() ?? pane?.getSelectedLibraryIDs?.()?.[0] ?? libraryID;
      const collection = pane?.getSelectedCollection?.() ?? pane?.getSelectedCollections?.()?.[0];
      if (collection?.libraryID === libraryID) { collectionKey = String(collection.key); }
    } catch {
      // Start from the user library.
    }

    const root = create(doc, "div", CLASS);
    const header = create(doc, "div", `${CLASS}__header`);
    header.append(create(doc, "div", `${CLASS}__title`, t("title", "Uniconnection")));
    const library = create(doc, "select", `${CLASS}__select`);
    const collection = create(doc, "select", `${CLASS}__select`);
    const subLabel = create(doc, "label", `${CLASS}__check`);
    const subcollections = create(doc, "input");
    subcollections.type = "checkbox";
    subLabel.append(subcollections, doc.createTextNode(` ${t("subcollections", "Include subcollections")}`));
    const refresh = create(doc, "div", `${CLASS}__action`, "⟳");
    refresh.title = t("refresh", "Read the library, Raw and Canvas files again");
    refresh.setAttribute("role", "button");
    const status = create(doc, "div", `${CLASS}__status`);
    header.append(library, collection, subLabel, refresh, status);

    const surface = create(doc, "div", `${CLASS}__surface`);
    root.append(header, surface);
    container.append(root);

    const view: HomeView = {
      win, tabID, root, libraryID, collectionKey, subcollections: false,
      paperCount: 0, scopePapers: [], links: [],
      loading: false, generation: 0, stale: false,
      ui: { library, collection, subcollections, status, surface },
    };
    view.canvas = this.makeCanvas(view);

    library.addEventListener("change", () => {
      view.libraryID = Number(library.value);
      view.collectionKey = "";
      void this.load(view);
    });
    collection.addEventListener("change", () => {
      view.collectionKey = collection.value;
      void this.load(view);
    });
    subcollections.addEventListener("change", () => {
      view.subcollections = subcollections.checked;
      void this.load(view);
    });
    refresh.addEventListener("click", () => { void this.load(view, true); });
    return view;
  }

  private makeCanvas(view: HomeView): ProjectCanvas {
    return new ProjectCanvas({
      win: view.win,
      paper: (key) => (view.summary ?? summaryOf)(key),
      files: (key) => {
        const item = itemOf(key);
        return item ? attachmentSummary(item) : { hasPDF: false, hasRaw: false, hasCanvas: false };
      },
      open: (key, target) => { void this.openTarget(view, key, target); },
      showPaper: (key, element, tools) => this.showDrawer(view, key, element, tools),
      hidePaper: () => { view.drawer = undefined; },
      peekPaper: (key) => this.peek(view, key),
      reveal: (itemID) => this.reveal(view, itemID),
      fetchReferences: (item) => this.deps.fetchReferences(item, false),
    }, view.ui.surface);
  }

  private async load(view: HomeView, rebuild = false): Promise<void> {
    const generation = ++view.generation;
    view.loading = true;
    view.stale = false;
    view.error = undefined;
    // Opened from a feed, or the group is gone: the picker has no entry for it.
    if (!homeLibraries().some((each) => each.libraryID === view.libraryID)) {
      view.libraryID = Zotero.Libraries.userLibraryID;
      view.collectionKey = "";
    }
    this.drawScope(view);
    this.drawStatus(view);
    try {
      if (rebuild) { paperLinks.clear(); }
      // Every library's Raw and Canvas: a mention may cross libraries.
      const [refresh] = await Promise.all([paperLinks.refresh(), vaultMentions.ready()]);
      const collectionKey = view.collectionKey;
      const items = await this.scopeItems(view);
      // A deleted collection falls back to the whole library; show that in the picker.
      if (view.collectionKey !== collectionKey && generation === view.generation) { this.drawScope(view); }
      if (generation !== view.generation) { return; }
      const scope = new Map(items.map((item) => [`${item.libraryID}:${item.key}`, item]));
      view.paperCount = scope.size;
      view.refresh = refresh;
      const summary = cachedSummaries();
      view.summary = summary;
      view.scopePapers = [...scope.keys()].map((key) => summary(key)).filter((each): each is HomePaper => Boolean(each));
      view.links = linkPairs(paperLinks.index.mentions());
      view.canvas?.update(view.scopePapers, view.links);
    } catch (error) {
      if (generation !== view.generation) { return; }
      view.error = String((error as Error)?.message || error);
      ztoolkit.log("[uniconnection] load failed", error);
    } finally {
      if (generation === view.generation) {
        view.loading = false;
        this.draw(view);
      }
    }
  }

  private async scopeItems(view: HomeView): Promise<Zotero.Item[]> {
    const live = (item: Zotero.Item) => item.isRegularItem() && !item.deleted;
    if (!view.collectionKey) {
      return (await Zotero.Items.getAll(view.libraryID, true, false) as Zotero.Item[]).filter(live);
    }
    const collection = Zotero.Collections.getByLibraryAndKey(view.libraryID, view.collectionKey) as
      Zotero.Collection | false;
    if (!collection) {
      view.collectionKey = "";
      return this.scopeItems(view);
    }
    const collections = [collection];
    if (view.subcollections) {
      collections.push(...(Zotero.Collections.getByParent(collection.id, true) as Zotero.Collection[]));
    }
    const items = new Map<number, Zotero.Item>();
    for (const each of collections) {
      for (const item of each.getChildItems(false, false) as Zotero.Item[]) {
        if (live(item)) { items.set(item.id, item); }
      }
    }
    return [...items.values()];
  }

  private drawScope(view: HomeView): void {
    const doc = view.win.document;
    const { library, collection, subcollections } = view.ui;
    library.replaceChildren(...homeLibraries()
      .map((each) => option(doc, String(each.libraryID), String(each.name))));
    library.value = String(view.libraryID);

    const all = Zotero.Collections.getByLibrary(view.libraryID, true) as Zotero.Collection[];
    const byParent = new Map<string, Zotero.Collection[]>();
    for (const each of all) {
      const parent = String(each.parentKey || "");
      byParent.set(parent, [...(byParent.get(parent) || []), each]);
    }
    const options = [option(doc, "", t("all-items", "All items"))];
    const walk = (parent: string, depth: number) => {
      for (const each of (byParent.get(parent) || []).sort((a, b) => a.name.localeCompare(b.name))) {
        options.push(option(doc, String(each.key), `${"  ".repeat(depth)}${each.name}`));
        walk(String(each.key), depth + 1);
      }
    };
    walk("", 0);
    collection.replaceChildren(...options);
    collection.value = view.collectionKey;
    subcollections.checked = view.subcollections;
    subcollections.disabled = !view.collectionKey;
  }

  private drawStatus(view: HomeView): void {
    const status = view.ui.status;
    status.title = "";
    if (view.loading) {
      status.textContent = t("loading", "Reading Raw and Canvas files…");
      return;
    }
    if (view.error) {
      status.textContent = view.error;
      return;
    }
    const parts = [t("papers", "{ $count } papers", { count: view.paperCount })];
    const failed = paperLinks.index.failures();
    if (failed.length) {
      parts.push(t("unreadable", "{ $count } notes unreadable", { count: failed.length }));
      status.title = failed.slice(0, 10).map((each) => `${each.source.title}: ${each.error}`).join("\n");
    }
    if (view.refresh?.unavailable) {
      parts.push(t("unavailable", "{ $count } notes not on this computer", { count: view.refresh.unavailable }));
    }
    for (const snapshot of vaultMentions.index.snapshots()) {
      parts.push(t("vault-synced", "Vault { $vault } synced { $time }", {
        vault: snapshot.vaultName, time: syncedAgo(snapshot.receivedAt),
      }));
    }
    status.textContent = parts.join(" · ");
  }

  private draw(view: HomeView): void {
    if (!view.root.isConnected) { return; }
    this.drawStatus(view);
    if (view.drawer?.page) { this.drawPage(view, view.drawer); }
  }

  private mentionsElement(view: HomeView, citing: string, mentions: HomeMention[]): HTMLElement {
    const list = create(view.win.document, "div", `${CLASS}__passages`);
    for (const mention of mentions) { list.append(this.mentionElement(view, citing, mention)); }
    return list;
  }

  /** One evidence unit: its text, its PDF anchors, and the Raw or Canvas it is in. */
  private mentionElement(view: HomeView, citing: string, mention: HomeMention): HTMLElement {
    const doc = view.win.document;
    const element = create(doc, "div", `${CLASS}__passage`);
    element.append(create(doc, "span", `${CLASS}__quote`, mention.text || "…"));
    const buttons = create(doc, "span", `${CLASS}__passage-actions`);
    mention.pdf.forEach((url, index) => {
      const page = pdfAnchorPage(url);
      const label = page ? `PDF p. ${page}` : mention.pdf.length > 1 ? `PDF ${index + 1}` : "PDF";
      buttons.append(this.button(doc, label, t("open-anchor-hint", "Open the PDF at this passage"), () => {
        void openPdfAnchor(url).then((opened) => {
          if (!opened) { this.notice(view, t("anchor-missing", "That PDF or annotation is not in the library.")); }
        }).catch((error) => this.failed(view, "pdf", error));
      }, "pdf"));
    });
    // Vault notes are drawn by noteElement, without their passages.
    if (mention.purpose === "vault") { return element; }
    const { attachmentKey, purpose } = mention;
    const hint = purpose === "canvas"
      ? t("open-mention-canvas-hint", "Open the Canvas in Obsidian at the card holding this mention")
      : t("open-mention-raw-hint", "Open the Raw in Obsidian at the line holding this mention (line { $line })", { line: mention.line + 1 });
    buttons.append(this.button(doc, purpose === "canvas" ? "Canvas" : "Raw", hint,
      () => { this.openSource(view, citing, { attachmentKey, purpose }, { line: mention.line, nodeId: mention.nodeId }); }, purpose));
    element.append(buttons);
    return element;
  }

  private button(doc: Document, label: string, title: string, run: () => void, target?: string): HTMLElement {
    const element = create(doc, "span", `${CLASS}__open`, label);
    element.setAttribute("role", "button");
    element.title = title;
    if (target) { element.dataset.target = target; }
    element.addEventListener("click", (event) => {
      event.stopPropagation();
      run();
    });
    element.addEventListener("dblclick", (event) => event.stopPropagation());
    return element;
  }

  /** Buttons opening what the paper has: PDF, Raw, Canvas (made on demand), library. */
  private actions(view: HomeView, scopedKey: string, className: string): HTMLElement {
    const doc = view.win.document;
    const bar = create(doc, "span", className);
    const item = itemOf(scopedKey);
    if (!item) { return bar; }
    let files = { hasPDF: false, hasRaw: false, hasCanvas: false };
    try {
      files = attachmentSummary(item);
    } catch (error) {
      ztoolkit.log("[uniconnection] reading attachments failed", error);
    }
    const button = (target: OpenTarget, label: string, title: string) => {
      bar.append(this.button(doc, label, title, () => { void this.openTarget(view, scopedKey, target); }, target));
    };
    if (files.hasPDF) { button("pdf", "PDF", t("open-pdf-hint", "Open the PDF")); }
    if (files.hasRaw) { button("raw", "Raw", t("open-raw-hint", "Open the Raw Markdown")); }
    button("canvas", files.hasCanvas ? "Canvas" : "+ Canvas", files.hasCanvas
      ? t("open-canvas-hint", "Open the Canvas")
      : t("create-canvas-hint", "Create an empty Canvas for this paper and open it"));
    button("library", "⌖", t("reveal-hint", "Show in the library"));
    return bar;
  }

  private async openTarget(view: HomeView, scopedKey: string, target: OpenTarget): Promise<void> {
    const item = itemOf(scopedKey);
    if (!item) { return; }
    const pane = (view.win as any).ZoteroPane;
    try {
      switch (target) {
        case "library":
          this.reveal(view, item.id);
          return;
        case "pdf": {
          const pdf = pdfAttachment(item);
          if (pdf) { await pane.viewAttachment(pdf.id); } else { this.reveal(view, item.id); }
          return;
        }
        case "raw": {
          const raw = rawAttachment(item);
          if (raw) { await pane.viewAttachment(raw.id); }
          return;
        }
        case "canvas": {
          const canvas = canvasAttachment(item) || (await ensureCanvasAttachment(item)).attachment;
          await pane.viewAttachment(canvas.id);
          return;
        }
      }
    } catch (error) {
      this.failed(view, target, error);
    }
  }

  /** A Vault note in Obsidian, at the mention when one is given. */
  private openNote(view: HomeView, note: HomeNote, line?: number, nodeId?: string): void {
    try {
      launchObsidianURL(obsidianNoteURL(note, line, nodeId));
    } catch (error) {
      this.failed(view, "obsidian", error);
    }
  }

  /**
   * A paper's Zotero Raw or Canvas in Obsidian, at the line or card holding a mention.
   * Obsidian, not Zotero's file handler, so the mention can be shown; the plugin finds
   * the file through the bridge. The Vault to open it in is the one that reported last.
   */
  private openSource(
    view: HomeView,
    citing: string,
    source: { attachmentKey: string; purpose: "raw" | "canvas" },
    position: { line?: number; nodeId?: string },
  ): void {
    const separator = citing.indexOf(":");
    const vault = vaultMentions.index.lastReporter();
    try {
      launchObsidianURL(obsidianSourceURL({
        libraryID: Number(citing.slice(0, separator)), itemKey: citing.slice(separator + 1), ...source,
      }, position, vault?.vaultName));
    } catch (error) {
      this.failed(view, source.purpose, error);
    }
  }

  /**
   * A Vault note that mentions a paper: its name and how many mentions, without their
   * passages. Clicking it opens the note in Obsidian at its first mention.
   */
  private noteElement(view: HomeView, note: HomeNote, mentions: HomeMention[]): HTMLElement {
    const doc = view.win.document;
    const element = create(doc, "div", `${CLASS}__partner ${CLASS}__vault-note`);
    const line = create(doc, "div", `${CLASS}__partner-line`);
    const meta = create(doc, "span", `${CLASS}__partner-meta`, `❝ ${mentions.length}`);
    const time = Math.max(0, ...mentions.map((mention) => mention.time || 0));
    if (time) { meta.textContent += ` · ${relativeTime(time)}`; }
    line.append(this.noteText(doc, note, `${CLASS}__partner-text`), meta);
    line.setAttribute("role", "button");
    line.title = `${t("open-note-hint", "Open { $note } in Obsidian", { note: note.title })}\n${note.vaultName}: ${note.path}`;
    const first = mentions[0];
    line.addEventListener("click", (event) => {
      event.stopPropagation();
      this.openNote(view, note, first?.line, first?.nodeId);
    });
    line.addEventListener("dblclick", (event) => event.stopPropagation());
    element.append(line);
    return element;
  }

  private failed(view: HomeView, what: string, error: unknown): void {
    ztoolkit.log(`[uniconnection] opening ${what} failed`, error);
    this.notice(view, t("open-failed", "Could not open it: { $error }", {
      error: String((error as Error)?.message || error),
    }));
  }

  private notice(view: HomeView, text: string): void {
    view.ui.status.textContent = text;
  }

  // ------------------------------------------------------------------ paper page

  private showPaper(view: HomeView, slot: PageSlot, scopedKey: string): void {
    if (!itemOf(scopedKey)?.isRegularItem()) { return; }
    if (slot.page?.scopedKey === scopedKey) { return; }
    if (slot.page) { slot.history.push(slot.page); }
    slot.page = emptyPage(scopedKey, slot);
    this.drawPage(view, slot);
    slot.element.scrollTop = 0;
  }

  private back(view: HomeView, slot: PageSlot): void {
    slot.page = slot.history.pop();
    if (slot.page) {
      this.drawPage(view, slot);
    } else {
      // The drawer's first paper was deleted: the canvas closes the drawer.
      slot.element.replaceChildren();
      view.canvas?.closePaper();
    }
  }

  /** The project canvas shows `scopedKey` in its drawer, a fresh page unless it is already there. */
  private showDrawer(
    view: HomeView,
    scopedKey: string,
    element: HTMLElement,
    tools: (scopedKey: string) => HTMLElement | undefined,
  ): void {
    const current = view.drawer;
    if (current?.element === element && current.page?.scopedKey === scopedKey) { return; }
    view.drawer = { element, drawer: true, history: [], tools };
    this.showPaper(view, view.drawer, scopedKey);
  }

  /**
   * The canvas's pointer came onto `key`'s node: unfold its groups on the drawer's page
   * instead of the last one's, in place, and bring the first into view.
   */
  private peek(view: HomeView, key: string): void {
    const slot = view.drawer;
    if (!slot || slot.peek === key) { return; }
    slot.peek = key;
    let first: HTMLElement | undefined;
    for (const element of Array.from(slot.element.querySelectorAll(`.${CLASS}__section .${CLASS}__partner`)) as HTMLElement[]) {
      const peeking = element.dataset.key === key;
      element.classList.toggle("is-peek", peeking);
      if (peeking) { first ??= element; }
    }
    first?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  private drawPage(view: HomeView, slot: PageSlot): void {
    const page = slot.page;
    if (!page || !view.root.isConnected) { return; }
    const doc = view.win.document;
    const item = itemOf(page.scopedKey);
    if (!item?.isRegularItem()) {
      // Deleted while on show.
      this.back(view, slot);
      return;
    }
    const paper = paperOf(item);
    const scrollTop = slot.element.scrollTop;

    const header = create(doc, "div", `${CLASS}__page-header`);
    // The drawer's first page has no Back: the canvas closes the drawer.
    if (slot.history.length) {
      const back = create(doc, "div", `${CLASS}__action`, t("back", "← Back"));
      back.setAttribute("role", "button");
      back.addEventListener("click", () => this.back(view, slot));
      header.append(back);
    }
    const title = create(doc, "div", `${CLASS}__page-title`);
    title.append(this.icon(doc, paper), this.paperText(doc, paper, `${CLASS}__page-text`));
    const actions = this.actions(view, page.scopedKey, `${CLASS}__actions ${CLASS}__page-actions`);
    actions.append(this.fetchReferencesButton(view, page, item));
    const tools = slot.tools?.(page.scopedKey);
    if (tools) { actions.append(tools); }
    header.append(title, actions);

    const reference = { libraryID: item.libraryID, itemKey: item.key };
    const sections = [
      this.keySection(view, slot, paperLinks.index.keyPassages(reference), page.scopedKey),
      this.relationSection(view, slot, "references", paperLinks.index.references(reference), page.scopedKey),
      this.relationSection(view, slot, "citations", paperLinks.index.citations(reference), page.scopedKey,
        vaultMentions.index.citations(reference)),
    ];
    slot.element.replaceChildren(header, ...sections.filter((section): section is HTMLElement => Boolean(section)));
    slot.element.scrollTop = scrollTop;
    view.canvas?.paperShown(page.scopedKey);
  }

  /**
   * Key: the passages this paper's own Raw and Canvas link to the paper itself
   * (docs/UNICONNECTION.md §1), open and in reading order; drawn only when there are some.
   */
  private keySection(view: HomeView, slot: PageSlot, passages: PaperMention[], own: string): HTMLElement | undefined {
    if (!passages.length) { return undefined; }
    const doc = view.win.document;
    const section = create(doc, "div", `${CLASS}__section ${CLASS}__key`);
    section.classList.toggle("is-compact", slot.drawer);
    const heading = create(doc, "div", `${CLASS}__heading`, `${t("column-key", "Key")} · ${passages.length}`);
    heading.title = t("key-hint", "Passages this paper's own Raw and Canvas link to the paper itself");
    section.append(heading, this.mentionsElement(view, own, passages.map(homeMention)));
    return section;
  }

  /** References: what this paper's notes mention. Citations: whose notes, and which Vault notes, mention it. */
  private relationSection(
    view: HomeView,
    slot: PageSlot,
    kind: "references" | "citations",
    groups: MentionGroup[],
    own: string,
    notes: VaultNoteGroup[] = [],
  ): HTMLElement {
    const doc = view.win.document;
    const section = create(doc, "div", `${CLASS}__section`);
    const label = kind === "references" ? t("column-references", "References") : t("column-citations", "Citations");
    section.append(create(doc, "div", `${CLASS}__heading`, `${label} · ${groups.length + notes.length}`));
    if (!groups.length && !notes.length) {
      if (view.loading) {
        section.append(create(doc, "div", `${CLASS}__empty`, t("loading", "Reading Raw and Canvas files…")));
      }
      return section;
    }
    // The drawer is narrow: its groups start folded, and the paper under the canvas's pointer unfolds.
    section.classList.toggle("is-compact", slot.drawer);
    const page = slot.page;
    for (const group of groups) {
      const key = scopedKeyOf(group.paper);
      const other = (view.summary ?? summaryOf)(key);
      const id = `${kind}|${key}`;
      const element = create(doc, "div", `${CLASS}__partner`);
      element.dataset.key = key;
      element.classList.toggle("is-open", slot.drawer === Boolean(page?.toggled.has(id)));
      element.classList.toggle("is-peek", slot.peek === key);
      element.classList.toggle("is-missing", !other);
      const line = create(doc, "div", `${CLASS}__partner-line`);
      line.append(create(doc, "span", `${CLASS}__chevron`, "▸"));
      line.append(other
        ? this.paperText(doc, other, `${CLASS}__partner-text`)
        : create(doc, "span", `${CLASS}__partner-text`, `${t("missing", "Not in the library")} (${key})`));
      line.append(create(doc, "span", `${CLASS}__partner-meta`, `❝ ${group.mentions.length}`));
      line.title = other
        ? t("partner-hint", "Click to fold, double-click to open this paper's page")
        : t("page-partner-fold-hint", "Click to fold");
      line.addEventListener("click", (event) => {
        event.stopPropagation();
        // In place, so a double-click lands on the same element.
        if (page?.toggled.has(id)) { page.toggled.delete(id); } else { page?.toggled.add(id); }
        element.classList.toggle("is-open");
      });
      if (other) {
        line.append(this.actions(view, key, `${CLASS}__partner-actions`));
        line.addEventListener("dblclick", () => this.showPaper(view, slot, key));
      }
      const citing = kind === "references" ? own : key;
      element.append(line, this.mentionsElement(view, citing, group.mentions.map(homeMention)));
      section.append(element);
    }
    if (notes.length) {
      section.append(create(doc, "div", `${CLASS}__subheading`, t("page-notes", "Vault notes · { $count }", { count: notes.length })));
    }
    for (const group of notes) {
      section.append(this.noteElement(view, group.note, group.mentions.map(vaultHomeMention)));
    }
    return section;
  }

  /** A Vault note's title, with its Vault and folder for telling notes of one name apart. */
  private noteText(doc: Document, note: HomeNote, className: string): HTMLElement {
    const element = create(doc, "span", className);
    element.append(create(doc, "span", `${CLASS}__note-icon`, note.format === "canvas" ? "▦" : "✎"));
    element.append(create(doc, "strong", undefined, note.title));
    const folder = note.path.includes("/") ? note.path.slice(0, note.path.lastIndexOf("/")) : "";
    element.append(create(doc, "span", `${CLASS}__note-path`, ` · ${note.vaultName}${folder ? ` / ${folder}` : ""}`));
    return element;
  }

  // ------------------------------------------------------------------ references

  /**
   * Fetch References: the page's one way to the providers, on a click only. What they
   * return is saved and becomes the canvas's dashed lines; with References already
   * saved, it asks again.
   */
  private fetchReferencesButton(view: HomeView, page: PaperPage, item: Zotero.Item): HTMLElement {
    const button = this.button(view.win.document, page.fetching
      ? t("references-fetching", "Fetching References…")
      : t("references-fetch", "Fetch References"),
    t("references-fetch-hint", "Ask the providers for this paper's References (again, if some are saved); the project canvas's dashed lines come from them"),
    () => { void this.fetchReferences(view, page, item); }, "references");
    button.classList.toggle("is-busy", page.fetching);
    return button;
  }

  private async fetchReferences(view: HomeView, page: PaperPage, item: Zotero.Item): Promise<void> {
    if (page.fetching) { return; }
    page.fetching = true;
    this.redrawPage(view, page);
    try {
      const saved = await this.deps.cachedReferences(item);
      const snapshot = await this.deps.fetchReferences(item, Boolean(saved));
      if (this.live(view)) {
        this.notice(view, t("references-fetched", "{ $count } References saved for { $paper }", {
          count: snapshot.items.length, paper: paperCredit(paperOf(item)) || String(item.getField("title") || ""),
        }));
        view.canvas?.referencesChanged();
      }
    } catch (error) {
      ztoolkit.log("[uniconnection] fetching References failed", error);
      if (this.live(view)) {
        this.notice(view, t("references-failed", "Could not fetch References: { $error }", {
          error: String((error as Error)?.message || error),
        }));
      }
    } finally {
      page.fetching = false;
      this.redrawPage(view, page);
    }
  }

  /** Redraw only while `page` is still the one on show in an open drawer of a live tab. */
  private redrawPage(view: HomeView, page: PaperPage): void {
    const slot = page.slot;
    if (this.live(view) && slot.page === page && slot === view.drawer) { this.drawPage(view, slot); }
  }

  // ------------------------------------------------------------------ shared

  private icon(doc: Document, paper: HomePaper): HTMLElement {
    const icon = create(doc, "img", `${CLASS}__icon`);
    try {
      icon.setAttribute("src", Zotero.ItemTypes.getImageSrc((paper.type || "journalArticle") as any) as string);
    } catch {
      // An unknown type has no icon.
    }
    return icon;
  }

  private paperText(doc: Document, paper: HomePaper, className: string): HTMLElement {
    const text = create(doc, "div", className);
    const credit = paperCredit(paper);
    if (credit) { text.append(create(doc, "span", `${CLASS}__credit`, `${credit} `)); }
    text.append(create(doc, "span", `${CLASS}__name`, paper.title || "Untitled"));
    text.title = [credit, paper.title, paper.venue].filter(Boolean).join(" · ");
    return text;
  }

  private reveal(view: HomeView, itemID: number): void {
    const win = view.win as any;
    win.Zotero_Tabs?.select?.("zotero-pane");
    win.ZoteroPane?.selectItem?.(itemID);
  }
}

const HOME_CSS = `
  .${BUTTON_CLASS} {
    list-style-image: url("chrome://${config.addonRef}/content/icons/reference.svg");
    -moz-context-properties: fill, fill-opacity;
    fill: currentColor;
  }
  .${CLASS} {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 8px;
    height: 100%;
    min-height: 0;
    box-sizing: border-box;
    padding: 10px 12px 12px;
    background: var(--material-background, Canvas);
    color: var(--fill-primary, CanvasText);
  }
  .${CLASS}__header {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--material-border, rgb(128 128 128 / 30%));
  }
  .${CLASS}__title {
    font-size: 1.2em;
    font-weight: 600;
    margin-right: 8px;
  }
  .${CLASS}__select {
    padding: 3px 6px;
    border-radius: 4px;
    border: 1px solid var(--material-border, rgb(128 128 128 / 35%));
    background: var(--material-background, transparent);
    color: inherit;
  }
  .${CLASS}__check { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
  .${CLASS}__status { margin-left: auto; opacity: 0.7; }
  .${CLASS}__action {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 4px;
    border: 1px solid rgb(128 128 128 / 35%);
    background: rgb(128 128 128 / 10%);
    cursor: pointer;
    user-select: none;
  }
  .${CLASS}__action:hover { background: rgb(128 128 128 / 22%); }
  .${CLASS}__surface { flex: 1; min-height: 0; display: flex; }
  .${CLASS}__heading { padding: 0 8px; font-weight: 600; }
  .${CLASS}__empty { margin: 8px; opacity: 0.7; }
  .${CLASS}__partner-line {
    display: flex;
    align-items: baseline;
    gap: 6px;
    padding: 1px 4px;
    border-radius: 3px;
    font-size: 0.92em;
    cursor: pointer;
  }
  .${CLASS}__partner-line:hover { background: var(--fill-quinary, rgb(128 128 128 / 10%)); }
  .${CLASS}__partner.is-missing .${CLASS}__partner-text { opacity: 0.55; font-style: italic; }
  .${CLASS}__chevron { flex: none; width: 10px; opacity: 0.6; }
  .${CLASS}__partner-text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .${CLASS}__partner.is-open .${CLASS}__partner-text { white-space: normal; }
  .${CLASS}__partner-meta { flex: none; opacity: 0.65; white-space: nowrap; }
  .${CLASS}__passages { padding: 2px 4px 4px 20px; }
  .${CLASS}__passage {
    display: flex;
    gap: 6px;
    align-items: baseline;
    margin: 3px 0;
    padding: 3px 6px;
    border-left: 2px solid var(--accent-yellow, #ffd400);
    background: var(--fill-quinary, rgb(128 128 128 / 8%));
  }
  .${CLASS}__quote { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .${CLASS}__passage-actions { flex: none; display: inline-flex; gap: 3px; }
  .${CLASS}__icon { flex: none; width: 14px; height: 14px; margin-top: 2px; }
  .${CLASS}__credit { font-weight: 600; }
  .${CLASS}__name { opacity: 0.85; }
  .${CLASS}__actions { display: flex; flex-wrap: wrap; gap: 4px; margin: 3px 0 0 20px; }
  .${CLASS}__partner-actions { flex: none; display: none; gap: 3px; }
  .${CLASS}__partner-line:hover .${CLASS}__partner-actions { display: inline-flex; }
  .${CLASS}__open {
    padding: 0 6px;
    border-radius: 3px;
    border: 1px solid rgb(128 128 128 / 30%);
    font-size: 0.8em;
    line-height: 1.6;
    cursor: pointer;
    user-select: none;
    white-space: nowrap;
    opacity: 0.8;
  }
  .${CLASS}__open:hover { opacity: 1; background: rgb(128 128 128 / 18%); }
  .${CLASS}__open[data-target="pdf"] { border-color: color-mix(in srgb, var(--accent-red, #db2c3a) 50%, transparent); }
  .${CLASS}__open[data-target="obsidian"] { border-color: color-mix(in srgb, var(--accent-purple, #a28ae5) 35%, transparent); }
  .${CLASS}__note-icon { margin-inline-end: 4px; opacity: .7; }
  .${CLASS}__vault-note .${CLASS}__partner-line { cursor: pointer; }
  .${CLASS}__note-path { opacity: .6; font-weight: normal; }
  .${CLASS}__subheading { margin: 10px 0 4px; font-weight: 600; opacity: .8; }
  .${CLASS}__open[data-target="canvas"] { border-color: color-mix(in srgb, var(--accent-purple, #a28ae5) 60%, transparent); }
  .${CLASS}__page-header { display: flex; align-items: flex-start; gap: 10px; flex-wrap: wrap; }
  /* A real basis, so a narrow drawer wraps the actions below the title instead of squeezing the title to a sliver. */
  .${CLASS}__page-title { flex: 1 1 240px; min-width: 0; display: flex; gap: 6px; align-items: flex-start; font-size: 1.1em; }
  .${CLASS}__page-text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .${CLASS}__page-actions { margin: 0; }
  .${CLASS}__section {
    border: 1px solid var(--material-border, rgb(128 128 128 / 30%));
    border-radius: 6px;
    padding: 8px 6px 6px;
  }
  .${CLASS}__section .${CLASS}__partner { margin: 4px 0 6px; }
  .${CLASS}__section .${CLASS}__partner-text { white-space: normal; overflow-wrap: anywhere; }
  .${CLASS}__section .${CLASS}__partner:not(.is-open):not(.is-peek) > .${CLASS}__passages { display: none; }
  .${CLASS}__section .${CLASS}__chevron { transition: transform 120ms ease-out; }
  .${CLASS}__section .${CLASS}__partner:is(.is-open, .is-peek) .${CLASS}__chevron { transform: rotate(90deg); }
  .${CLASS}__section .${CLASS}__partner.is-peek > .${CLASS}__partner-line {
    background: color-mix(in srgb, var(--accent-blue, #4a8fe0) 14%, transparent);
  }
  /* Narrow (the canvas drawer): each passage's buttons go below its text, not beside it. */
  .${CLASS}__key > .${CLASS}__passages { padding-left: 8px; }
  .${CLASS}__section.is-compact .${CLASS}__passages { padding-left: 16px; }
  .${CLASS}__key.is-compact > .${CLASS}__passages { padding-left: 8px; }
  .${CLASS}__section.is-compact .${CLASS}__passage { display: block; line-height: 1.4; }
  .${CLASS}__section.is-compact .${CLASS}__quote { display: block; }
  .${CLASS}__section.is-compact .${CLASS}__passage-actions { display: flex; flex-wrap: wrap; margin-top: 4px; }
`;
