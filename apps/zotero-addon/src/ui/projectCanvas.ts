/**
 * Project canvas: the Uniconnection tab's surface (docs/UNICONNECTION.md §4.3), a board
 * the user arranges papers on while reading.
 *
 * Left, the project picker and the paper list in two tabs. Related: the papers related
 * to the selected node that are not on the canvas yet, grouped by how — `@` links in
 * Raw / Canvas (`@→` / `@←`), the selection's cached References (`→`), cached
 * References citing it (`←`) — and how many related papers are already on it. All: the
 * papers in the tab's library / collection scope, related ones carrying the same
 * marks. Selecting a node turns to Related, clearing the selection back to All; each
 * tab keeps its own search. A row's `+` adds the paper beside the selected node.
 *
 * Right, the canvas: each paper a dot with its title below, where the user put it.
 * Nothing is laid out, and nothing is added but the paper dropped or added. No
 * relation is drawn until a node is focused: hovering previews, clicking selects. The
 * focused node's relations to the other nodes then show as arrows from the citing
 * paper to the cited one: solid for `@` links in Raw / Canvas, dashed for citations in
 * cached provider References. A node's colour is the user's own mark on this canvas
 * (read, important…), set in the drawer or the node's menu and kept in the canvas
 * file; an unmarked node is drawn hollow.
 *
 * The drawer, right, shows a paper's page, drawn by the tab: the selected node's, or
 * a list row's. Its left edge drags to resize it; the width is kept in a preference.
 * Hovering another node unfolds what the page says of that paper. Right-clicking a
 * node opens its menu: its colour, PDF, Raw, Canvas, copying its title or link,
 * removing it.
 *
 * The canvas is the user's own document (src/projects/projectCanvasStore.ts). Drawing
 * reads only local state: the Raw / Canvas link index the tab has loaded and the
 * References cache through UniConnection. Providers are asked only from an explicit
 * "Fetch References" click. No Zotero item is changed, except that "+ Canvas" makes a
 * paper's Canvas attachment, as on the paper page.
 *
 * Listeners are on elements this surface owns, except the document listener that
 * closes an open menu, which is removed with the menu; `destroy` cancels the frame,
 * the resize observer, a drawer resize under way and the timers, and flushes the
 * pending save.
 */

import { serializeLinkTarget } from "@unizero/links";
import { canvasDrawerWidth, setCanvasDrawerWidth } from "../modules/prefs";
import { uniConnection } from "../modules/uniConnection";
import { libraryScope } from "../zotero/libraryScope";
import { projectCanvasStore } from "../projects/projectCanvasStore";
import {
  CANVAS_COLORS,
  CANVAS_LIST_SORTS,
  DRAWER_DEFAULT_WIDTH,
  MAX_CANVAS_NODES,
  NODE_RADIUS,
  RELATED_GROUPS,
  canvasEdges,
  clampDrawerWidth,
  clampScale,
  fitCamera,
  freePlace,
  markLabel,
  relatedList,
  relatedMarks,
  sortCanvasList,
  type CanvasColor,
  type CanvasEdge,
  type CanvasLibraryScope,
  type CanvasListSort,
  type CanvasNodeDocument,
  type CanvasPair,
  type CanvasRelations,
  type ProjectCanvasDocument,
  type RelatedGroup,
  type RelatedList,
  type RelationMark,
} from "../projects/projectCanvasModel";
import { paperCredit, searchTokens, type HomePaper } from "./unizeroHomeModel";
import { XHTML, localizer } from "./xhtml";

const t = localizer("canvas");

const CLASS = "unizero-canvas";
const DRAG_TYPE = "application/x-unizero-paper";
const SAVE_DELAY_MS = 600;
const NOTICE_MS = 6000;
const LIST_PAGE = 400;
/** A press that moves less than this (screen px) is a click, not a drag. */
const DRAG_SLOP = 4;
/** Label font size and wrap width, in canvas units. */
const LABEL_PX = 12;
const LABEL_WIDTH = 170;
/** The grid's gap between the list, the canvas and the drawer (px); matches the CSS. */
const GRID_GAP = 10;
/** Arrow keys on the drawer's handle move its edge this far (px). */
const HANDLE_STEP = 24;
const ACCENT_FALLBACK = "#8b6cef";
const GREY_FALLBACK = "#8a8a8a";

/** Each palette entry's CSS variable, with the colour used where Zotero lacks it. */
const PALETTE: Record<CanvasColor, { variable: string; fallback: string }> = {
  1: { variable: "--accent-red", fallback: "#db2c3a" },
  2: { variable: "--accent-orange", fallback: "#ff8c19" },
  3: { variable: "--accent-yellow", fallback: "#e6b800" },
  4: { variable: "--accent-green", fallback: "#39b54a" },
  5: { variable: "--accent-blue", fallback: "#4072e5" },
};

function colorName(color?: CanvasColor): string {
  switch (color) {
    case 1: return t("color-red", "Red");
    case 2: return t("color-orange", "Orange");
    case 3: return t("color-yellow", "Yellow");
    case 4: return t("color-green", "Green");
    case 5: return t("color-blue", "Blue");
    default: return t("color-none", "No colour");
  }
}

function markHint(mark: RelationMark): string {
  switch (mark) {
    case "link-out": return t("mark-link-out", "The selected paper's Raw or Canvas links to it with @");
    case "link-in": return t("mark-link-in", "Its Raw or Canvas links to the selected paper with @");
    case "cites": return t("mark-cites", "In the selected paper's saved References");
    case "cited-by": return t("mark-cited-by", "Its saved References cite the selected paper");
  }
}

function groupLabel(group: RelatedGroup): string {
  switch (group) {
    case "link": return "@";
    case "references": return t("group-references", "References");
    case "citedBy": return t("group-cited-by", "Cited by");
  }
}

function groupHint(group: RelatedGroup): string {
  switch (group) {
    case "link": return t("group-link-hint", "Linked with @ in Raw or Canvas, either way");
    case "references": return t("group-references-hint", "In the selected paper's saved References");
    case "citedBy": return t("group-cited-by-hint", "Papers whose saved References cite the selected paper");
  }
}

export type CanvasOpenTarget = "pdf" | "raw" | "canvas" | "library";
type ListTab = "related" | "all";

export interface ProjectCanvasHost {
  win: Window;
  /** A library paper's summary, or undefined when it is not a live regular item. */
  paper(key: string): HomePaper | undefined;
  /** What the paper has to open; read when its menu opens. */
  files(key: string): { hasPDF: boolean; hasRaw: boolean; hasCanvas: boolean };
  /** Open the paper's PDF, Raw, Canvas (made on demand), or show it in the library. */
  open(key: string, target: CanvasOpenTarget): void;
  /**
   * Draw the paper's page into the drawer's `container`; moving to a related paper
   * stays there. `tools` gives the controls for the page's title row (its colour on
   * this canvas, or adding it), for whichever paper the page shows.
   */
  showPaper(key: string, container: HTMLElement, tools: (key: string) => HTMLElement | undefined): void;
  /** The drawer closed: forget its page. */
  hidePaper(): void;
  /** The pointer came onto `key`'s node: the drawer's page unfolds what it says of that paper instead. */
  peekPaper(key: string): void;
  /** Show the item in the library pane. */
  reveal(itemID: number): void;
  /** Ask the providers for the paper's References; only from an explicit click. */
  fetchReferences(item: Zotero.Item): Promise<unknown>;
}

interface CanvasUI {
  project: HTMLElement;
  projectName: HTMLElement;
  side: HTMLElement;
  tabs: Record<ListTab, HTMLElement>;
  search: HTMLInputElement;
  sort: HTMLSelectElement;
  list: HTMLElement;
  stage: HTMLElement;
  canvas: HTMLCanvasElement;
  fetch: HTMLElement;
  notice: HTMLElement;
  empty: HTMLElement;
  menu: HTMLElement;
  drawer: HTMLElement;
  handle: HTMLElement;
  drawerBody: HTMLElement;
}

interface Body {
  node: CanvasNodeDocument;
  /** Undefined for a node of a library this profile lacks. */
  key?: string;
}

interface Label {
  lines: string[];
  /** The widest line, in canvas units. */
  width: number;
}

/** What the open project menu shows: a row being renamed or asking to confirm deletion. */
type ProjectMenuState = { kind: "projects"; renaming?: string; confirming?: string };
type MenuState = ProjectMenuState | { kind: "node"; key?: string; node: CanvasNodeDocument };

function itemOf(key: string): Zotero.Item | undefined {
  const { libraryID, itemKey } = splitKey(key);
  const item = Zotero.Items.getByLibraryAndKey(libraryID, itemKey) as Zotero.Item | false;
  return item && !item.deleted ? item : undefined;
}

/** The local libraryID of a saved scope, or undefined when this profile has no such library. */
function libraryIDOf(scope: CanvasLibraryScope): number | undefined {
  if (scope === "library") { return Zotero.Libraries.userLibraryID; }
  for (const library of Zotero.Libraries.getAll() as any[]) {
    if (library.libraryType === "group" && libraryScope(library.libraryID) === scope) { return library.libraryID; }
  }
  return undefined;
}

/** The portable scope of a user or group library; feeds and unknown libraries have none. */
function scopeOf(libraryID: number): CanvasLibraryScope | undefined {
  const library = Zotero.Libraries.get(libraryID) as any;
  if (!library || (library.libraryType !== "user" && library.libraryType !== "group")) { return undefined; }
  return libraryScope(libraryID);
}

function splitKey(key: string): { libraryID: number; itemKey: string } {
  const separator = key.indexOf(":");
  return { libraryID: Number(key.slice(0, separator)), itemKey: key.slice(separator + 1) };
}

function keyOf(paper: HomePaper): string {
  return `${paper.libraryID}:${paper.itemKey}`;
}

/** Up to two lines no wider than `width`; breaks at spaces where it can, anywhere in CJK text. */
function wrapLabel(ctx: CanvasRenderingContext2D, text: string, width: number): Label {
  const lines: string[] = [];
  let rest = text.trim();
  while (rest && lines.length < 2) {
    if (ctx.measureText(rest).width <= width) {
      lines.push(rest);
      rest = "";
      break;
    }
    let end = 1;
    while (end < rest.length && ctx.measureText(rest.slice(0, end + 1)).width <= width) { end += 1; }
    const space = rest.lastIndexOf(" ", end);
    if (space > end * 0.5 && space < end) { end = space; }
    lines.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trim();
  }
  if (rest && lines.length) {
    let last = lines[lines.length - 1];
    while (last && ctx.measureText(`${last}…`).width > width) { last = last.slice(0, -1); }
    lines[lines.length - 1] = `${last}…`;
  }
  return { lines, width: Math.max(0, ...lines.map((line) => ctx.measureText(line).width)) };
}

export class ProjectCanvas {
  public readonly element: HTMLElement;
  private readonly win: Window;
  private readonly doc: Document;
  private readonly ui: CanvasUI;
  private canvases: ProjectCanvasDocument[] = [];
  private current?: ProjectCanvasDocument;
  /** The canvas files have been listed once; until then, requests wait in `pending`. */
  private loaded = false;
  private pending: { canvas?: string; paper?: string } = {};
  private bodies: Body[] = [];
  private byKey = new Map<string, Body>();
  private scope: HomePaper[] = [];
  private links: CanvasPair[] = [];
  /** Citing paper → library papers in its cached References (canvas papers and the selection). */
  private bibliography = new Map<string, Set<string>>();
  /** Papers whose References were asked for: whether something is cached (undefined: not answered yet). */
  private referencesRead = new Map<string, boolean | undefined>();
  /** Selected paper → library papers whose cached References cite it. */
  private citedBy = new Map<string, Set<string>>();
  /** Papers whose citers were asked for: true once answered. */
  private citedByRead = new Map<string, boolean>();
  /** Bumped whenever the nodes or the relations change, to drop derived caches. */
  private version = 0;
  private selected?: string;
  private hover?: string;
  private edges?: { focus?: string; version: number; edges: CanvasEdge[] };
  private related?: { focus: string; version: number; marks: Map<string, RelationMark[]>; list: RelatedList };
  private labels = new Map<string, Label>();
  private labelFont = "";
  private tab: ListTab = "all";
  private queries: Record<ListTab, string> = { related: "", all: "" };
  private listSort: CanvasListSort = "author";
  private listLimit = LIST_PAGE;
  /** Related groups the user folded. */
  private folded = new Set<RelatedGroup>();
  private menuState?: MenuState;
  /** A list redraw is queued for the end of the current task. */
  private listQueued = false;
  /** The paper the drawer shows, while it is open. */
  private drawerKey?: string;
  private drawerWidth = DRAWER_DEFAULT_WIDTH;
  /** Ends a drawer resize under way. */
  private stopResize?: () => void;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private noticeTimer?: ReturnType<typeof setTimeout>;
  private frame?: number;
  private resizeObserver?: ResizeObserver;
  private dirty = false;
  private fetching?: { done: number; total: number };
  private generation = 0;
  /** Bumped when cached References are dropped, so reads begun before are ignored. */
  private readGeneration = 0;
  private destroyed = false;

  private readonly closeOutside = (event: Event) => {
    const target = event.target as Node | null;
    if (target && (this.ui.menu.contains(target) || this.ui.project.contains(target))) { return; }
    this.closeMenu();
  };

  public constructor(private readonly host: ProjectCanvasHost, parent: HTMLElement) {
    this.win = host.win;
    this.doc = host.win.document;
    const el = this.el.bind(this);
    const root = el("div", CLASS);

    const side = el("div", `${CLASS}__side`);
    const project = el("div", `${CLASS}__project`);
    project.setAttribute("role", "button");
    project.tabIndex = 0;
    project.title = t("projects-hint", "Switch, create, rename or delete project canvases");
    const projectName = el("span", `${CLASS}__project-name`);
    project.append(projectName, el("span", `${CLASS}__chevron`, "▾"));
    const tabBar = el("div", `${CLASS}__tabs`);
    tabBar.setAttribute("role", "tablist");
    const tabs: Record<ListTab, HTMLElement> = {
      related: el("div", `${CLASS}__tab`),
      all: el("div", `${CLASS}__tab`),
    };
    tabs.related.title = t("tab-related-hint", "Papers related to the selected one that are not on the canvas yet");
    tabs.all.title = t("tab-all-hint", "Every paper in the library or collection chosen above");
    for (const each of Object.values(tabs)) {
      each.setAttribute("role", "tab");
      tabBar.append(each);
    }
    const search = el("input", `${CLASS}__search`);
    search.type = "search";
    search.placeholder = t("search", "Search this tab; drag a paper onto the canvas");
    const sort = el("select", `${CLASS}__sort`);
    sort.title = t("sort-hint", "Order of the paper list");
    const sortLabels: Record<CanvasListSort, string> = {
      author: t("sort-author", "Author"),
      title: t("sort-title", "Title"),
      year: t("sort-year", "Year (newest)"),
      added: t("sort-added", "Date added (newest)"),
      modified: t("sort-modified", "Date modified (newest)"),
      linked: t("sort-linked", "Most linked"),
    };
    for (const value of CANVAS_LIST_SORTS) {
      const option = el("option", undefined, sortLabels[value]);
      option.value = value;
      sort.append(option);
    }
    sort.value = this.listSort;
    const toolbar = el("div", `${CLASS}__toolbar`);
    toolbar.append(search, sort);
    const list = el("div", `${CLASS}__list`);
    side.append(project, tabBar, toolbar, list);

    const stage = el("div", `${CLASS}__stage`);
    stage.tabIndex = 0;
    const canvas = this.doc.createElementNS(XHTML, "canvas") as HTMLCanvasElement;
    canvas.className = `${CLASS}__graph`;
    const controls = el("div", `${CLASS}__controls`);
    const fit = el("span", `${CLASS}__control`, "⤢");
    fit.setAttribute("role", "button");
    fit.title = t("fit-hint", "Show every paper on the canvas");
    controls.append(fit);
    const fetch = el("span", `${CLASS}__fetch`);
    fetch.setAttribute("role", "button");
    fetch.title = t("fetch-hint", "Ask the providers for the References of the papers on the canvas that have none saved; dashed lines come from them");
    const notice = el("div", `${CLASS}__notice`);
    notice.hidden = true;
    const empty = el("div", `${CLASS}__empty`);
    stage.append(canvas, controls, fetch, notice, empty);

    const drawer = el("div", `${CLASS}__drawer`);
    drawer.hidden = true;
    const handle = el("div", `${CLASS}__drawer-handle`);
    handle.setAttribute("role", "separator");
    handle.setAttribute("aria-orientation", "vertical");
    handle.tabIndex = 0;
    handle.title = t("drawer-resize-hint", "Drag to resize the paper's page; double-click for the default width");
    const close = el("span", `${CLASS}__drawer-close`, "×");
    close.setAttribute("role", "button");
    close.title = t("drawer-close-hint", "Close the paper's page");
    const drawerBody = el("div", `${CLASS}__drawer-body`);
    drawer.append(handle, close, drawerBody);

    const menu = el("div", `${CLASS}__menu`);
    menu.hidden = true;
    root.append(side, stage, drawer, menu);
    parent.append(root);
    this.element = root;
    this.ui = { project, projectName, side, tabs, search, sort, list, stage, canvas, fetch, notice, empty, menu, drawer, handle, drawerBody };
    try {
      this.applyDrawerWidth(canvasDrawerWidth());
    } catch (error) {
      ztoolkit.log("[uniconnection] reading the drawer width failed", error);
      this.applyDrawerWidth(DRAWER_DEFAULT_WIDTH);
    }

    project.addEventListener("click", () => {
      if (this.menuState?.kind === "projects") { this.closeMenu(); } else { this.openProjectMenu({ kind: "projects" }); }
    });
    project.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        this.openProjectMenu({ kind: "projects" });
      }
    });
    tabs.related.addEventListener("click", () => this.setTab("related"));
    tabs.all.addEventListener("click", () => this.setTab("all"));
    fit.addEventListener("click", () => { this.fit(); });
    fetch.addEventListener("click", () => { void this.fetchMissing(); });
    search.addEventListener("input", () => {
      this.queries[this.tab] = search.value;
      this.listLimit = LIST_PAGE;
      this.drawList();
    });
    sort.addEventListener("change", () => {
      this.listSort = sort.value as CanvasListSort;
      this.listLimit = LIST_PAGE;
      this.ui.list.scrollTop = 0;
      this.drawList();
    });
    close.addEventListener("click", () => this.closeDrawer());
    drawer.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !event.defaultPrevented) { this.closeDrawer(); }
    });
    menu.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        this.closeMenu();
      }
    });
    this.wireHandle();
    this.wireStage();
    const Observer = (this.win as any).ResizeObserver as typeof ResizeObserver | undefined;
    if (Observer) {
      this.resizeObserver = new Observer(() => this.requestRender());
      this.resizeObserver.observe(stage);
    }
    this.drawTabs();
    void this.loadCanvases();
  }

  /** The tab loaded again: the list's papers and the Raw / Canvas links between papers. */
  public update(scope: HomePaper[], links: CanvasPair[]): void {
    this.scope = scope;
    this.links = links;
    this.labels.clear();
    // References may have been fetched or changed meanwhile; re-read them lazily.
    this.dropReferences();
    this.draw();
  }

  /** Cached References changed (fetched from the paper page): read them again. */
  public referencesChanged(): void {
    this.dropReferences();
    this.draw();
  }

  /** The id of the canvas on show, for a tab moving to another window. */
  public get canvasID(): string | undefined {
    return this.current?.id ?? this.pending.canvas;
  }

  /** Show the canvas `id` (a tab moved from another window), once the files are read. */
  public openCanvas(id: string): void {
    if (!this.loaded) {
      this.pending.canvas = id;
      return;
    }
    this.choose(id);
  }

  /**
   * Show `key`'s page in the drawer (the item menu's "Open in Uniconnection", a moved
   * tab): selected, if the paper is on the canvas; otherwise alone, with nothing
   * selected.
   */
  public showPaper(key: string): void {
    if (!this.loaded) {
      this.pending.paper = key;
      return;
    }
    if (this.byKey.has(key)) {
      this.focusNode(key);
      return;
    }
    this.select(undefined);
    this.openDrawer(key);
  }

  /** The drawer's page moved to another paper (a related one, or Back). */
  public paperShown(key: string): void {
    if (this.drawerKey === undefined || this.drawerKey === key) { return; }
    this.drawerKey = key;
    this.drawList();
  }

  /** The paper the drawer shows, while it is open. */
  public get drawerPaper(): string | undefined {
    return this.drawerKey;
  }

  /** The drawer's paper is gone (deleted while on show). */
  public closePaper(): void {
    this.closeDrawer();
  }

  public destroy(): void {
    if (this.destroyed) { return; }
    this.stopResize?.();
    this.closeMenu();
    this.closeDrawer();
    this.flush();
    this.destroyed = true;
    this.generation += 1;
    this.readGeneration += 1;
    if (this.frame !== undefined) { this.win.cancelAnimationFrame(this.frame); }
    this.frame = undefined;
    if (this.noticeTimer) { clearTimeout(this.noticeTimer); }
    this.noticeTimer = undefined;
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    this.element.remove();
  }

  // ------------------------------------------------------------------ documents

  private async loadCanvases(preferred?: string): Promise<void> {
    const generation = ++this.generation;
    let unreadable: string[] = [];
    try {
      const listing = await projectCanvasStore().list();
      if (this.destroyed || generation !== this.generation) { return; }
      this.canvases = listing.canvases;
      unreadable = listing.unreadable;
    } catch (error) {
      ztoolkit.log("[uniconnection] reading project canvases failed", error);
      this.notice(t("read-failed", "Could not read the project canvases: { $error }", { error: String((error as Error)?.message || error) }));
      return;
    }
    const id = preferred || this.pending.canvas || this.current?.id || this.canvases[0]?.id;
    const paper = this.pending.paper;
    this.pending = {};
    this.loaded = true;
    this.show(this.canvases.find((each) => each.id === id) || this.canvases[0]);
    if (paper) { this.showPaper(paper); }
    if (unreadable.length) {
      this.notice(t("unreadable", "{ $count } canvas files could not be read and were left as they are", { count: unreadable.length }));
    }
  }

  private show(document?: ProjectCanvasDocument): void {
    this.current = document;
    this.selected = undefined;
    this.closeDrawer();
    this.hover = undefined;
    this.bodies = [];
    this.byKey.clear();
    this.version += 1;
    this.setTab("all");
    this.drawProject();
    this.draw();
    if (document && !document.nodes.length) { this.centreCamera(); }
  }

  private async createCanvas(): Promise<void> {
    this.flush();
    try {
      const document = await projectCanvasStore().create(t("default-name", "Project { $count }", { count: this.canvases.length + 1 }));
      if (this.destroyed) { return; }
      await this.loadCanvases(document.id);
      // Name it straight away, in the menu.
      this.openProjectMenu({ kind: "projects", renaming: document.id });
    } catch (error) {
      this.failed(error);
    }
  }

  private choose(id: string): void {
    if (id === this.current?.id) { return; }
    const document = this.canvases.find((each) => each.id === id);
    if (!document) { return; }
    this.flush();
    this.show(document);
  }

  private rename(id: string, value: string): void {
    const document = this.canvases.find((each) => each.id === id);
    const name = value.trim().slice(0, 200);
    if (!document || !name || name === document.name) { return; }
    document.name = name;
    document.updatedAt = Date.now();
    if (document === this.current) {
      this.changed();
    } else {
      void projectCanvasStore().save(document).catch((error) => this.failed(error));
    }
    this.drawProject();
  }

  /** Removing the file cannot be undone; the menu asked to confirm first. */
  private removeCanvas(id: string): void {
    if (id === this.current?.id) {
      if (this.saveTimer) { clearTimeout(this.saveTimer); }
      this.saveTimer = undefined;
      this.dirty = false;
      this.current = undefined;
    }
    void projectCanvasStore().remove(id)
      .then(() => {
        if (this.destroyed) { return; }
        return this.loadCanvases();
      })
      .catch((error) => this.failed(error));
  }

  private changed(): void {
    if (!this.current) { return; }
    this.current.updatedAt = Date.now();
    this.dirty = true;
    if (this.saveTimer) { clearTimeout(this.saveTimer); }
    this.saveTimer = setTimeout(() => this.flush(), SAVE_DELAY_MS);
  }

  /** Write a pending change now. */
  private flush(): void {
    if (this.saveTimer) { clearTimeout(this.saveTimer); }
    this.saveTimer = undefined;
    if (!this.current || !this.dirty) { return; }
    this.dirty = false;
    void projectCanvasStore().save(this.current).catch((error) => this.failed(error));
  }

  private onCanvas(): Set<string> {
    return new Set(this.byKey.keys());
  }

  // ------------------------------------------------------------------ editing

  /** Put `key` at `at` (canvas coordinates), or move it there when it is on the canvas already. */
  private addPaper(key: string, at: { x: number; y: number }): void {
    const current = this.current;
    const scope = scopeOf(splitKey(key).libraryID);
    if (!current || !scope || !this.host.paper(key)) { return; }
    const point = { x: Math.round(at.x), y: Math.round(at.y) };
    const present = this.byKey.get(key);
    if (present) {
      present.node.x = point.x;
      present.node.y = point.y;
    } else {
      if (current.nodes.length >= MAX_CANVAS_NODES) {
        this.notice(t("full", "A canvas holds at most { $count } papers", { count: MAX_CANVAS_NODES }));
        return;
      }
      current.nodes.push({ library: scope, itemKey: splitKey(key).itemKey, ...point });
    }
    this.changed();
    this.draw();
  }

  /** The `+` of a list row or the drawer: beside the selected node, else in the middle of the view. */
  private addBeside(key: string): void {
    const anchor = this.selected ? this.byKey.get(this.selected) : undefined;
    const taken = this.bodies.map((body) => body.node);
    this.addPaper(key, freePlace(anchor?.node || this.stageCentre(), taken));
  }

  private removeNode(node: CanvasNodeDocument): void {
    const current = this.current;
    if (!current) { return; }
    const key = this.bodies.find((each) => each.node === node)?.key;
    current.nodes = current.nodes.filter((each) => each !== node);
    if (key && this.hover === key) { this.hover = undefined; }
    // The drawer stays on a paper removed while only shown there; it then offers adding it back.
    if (key && this.selected === key) { this.select(undefined); }
    this.changed();
    this.draw();
  }

  /** Mark a node with a palette colour, or clear the mark. The canvas file keeps it; Zotero is untouched. */
  private setColor(node: CanvasNodeDocument, color?: CanvasColor): void {
    if (!this.current?.nodes.includes(node) || node.color === color) { return; }
    if (color) { node.color = color; } else { delete node.color; }
    this.changed();
    this.requestRender();
    this.drawList();
    this.refreshTools();
    if (this.menuState?.kind === "node") { this.drawMenu(); }
  }

  /**
   * Select a node (or nothing): its page in the drawer, its relations drawn, and the
   * list on Related; nothing selected closes the drawer and turns the list to All.
   */
  private select(key?: string): void {
    const next = key && this.byKey.has(key) ? key : undefined;
    const changed = next !== this.selected;
    this.selected = next;
    if (next && this.host.paper(next)) {
      this.openDrawer(next);
    } else {
      this.closeDrawer();
    }
    if (changed) { this.setTab(next ? "related" : "all"); }
    this.requestRender();
    this.loadRelations();
    this.drawList();
  }

  // ------------------------------------------------------------------ drawer

  private openDrawer(key: string): void {
    const { drawer, drawerBody } = this.ui;
    if (!this.host.paper(key)) { return; }
    if (this.drawerKey === key && !drawer.hidden) { return; }
    this.drawerKey = key;
    drawer.hidden = false;
    this.element.classList.add("is-drawer-open");
    try {
      this.host.showPaper(key, drawerBody, (paper) => this.drawerTools(paper));
    } catch (error) {
      ztoolkit.log("[uniconnection] drawing the paper page failed", error);
    }
    this.drawList();
  }

  private closeDrawer(): void {
    if (this.drawerKey === undefined) { return; }
    this.drawerKey = undefined;
    this.ui.drawer.hidden = true;
    this.ui.drawerBody.replaceChildren();
    this.element.classList.remove("is-drawer-open");
    this.host.hidePaper();
    this.drawList();
  }

  /** The drawer page's title-row controls for `key`: its colour on this canvas, or adding it. */
  private drawerTools(key: string): HTMLElement | undefined {
    if (!this.current) { return undefined; }
    const bar = this.el("span", `${CLASS}__tools`);
    bar.dataset.key = key;
    this.fillTools(bar, key);
    return bar;
  }

  private fillTools(bar: HTMLElement, key: string): void {
    const body = this.byKey.get(key);
    if (body) {
      bar.replaceChildren(this.swatches(body.node));
      return;
    }
    const add = this.el("span", `${CLASS}__tool-add`, `＋ ${t("add-to-canvas", "Add to canvas")}`);
    add.setAttribute("role", "button");
    add.title = this.selected
      ? t("add-beside-hint", "Add to the canvas beside the selected paper")
      : t("add-hint", "Add to the canvas");
    add.addEventListener("click", (event) => {
      event.stopPropagation();
      this.addBeside(key);
    });
    bar.replaceChildren(add);
  }

  /** Redraw the drawer's title-row controls after the canvas changed. */
  private refreshTools(): void {
    for (const bar of Array.from(this.ui.drawerBody.querySelectorAll(`.${CLASS}__tools`)) as HTMLElement[]) {
      this.fillTools(bar, bar.dataset.key || "");
    }
  }

  /** The palette and "none"; the node's own colour is marked. */
  private swatches(node: CanvasNodeDocument): HTMLElement {
    const bar = this.el("span", `${CLASS}__swatches`);
    bar.title = t("color-hint", "Mark this paper on this canvas (read, important…); only this canvas keeps the mark");
    for (const color of [...CANVAS_COLORS, undefined]) {
      const swatch = this.el("span", `${CLASS}__swatch`);
      swatch.setAttribute("role", "button");
      swatch.dataset.color = color ? String(color) : "none";
      swatch.classList.toggle("is-current", node.color === color);
      swatch.title = colorName(color);
      swatch.addEventListener("click", (event) => {
        event.stopPropagation();
        this.setColor(node, color);
      });
      bar.append(swatch);
    }
    return bar;
  }

  private applyDrawerWidth(width: number): void {
    this.drawerWidth = clampDrawerWidth(width);
    this.element.style.setProperty("--unizero-drawer-width", `${this.drawerWidth}px`);
  }

  /** The width the canvas and the drawer share, as the grid lays them out now. */
  private drawerRoom(): number {
    const root = this.element.getBoundingClientRect().width;
    const side = this.ui.side.getBoundingClientRect().width;
    return root - side - 2 * GRID_GAP;
  }

  private saveDrawerWidth(): void {
    try {
      setCanvasDrawerWidth(this.drawerWidth);
    } catch (error) {
      ztoolkit.log("[uniconnection] saving the drawer width failed", error);
    }
  }

  /** The drawer's left edge: drag, or arrow keys, to resize; double-click for the default. */
  private wireHandle(): void {
    const { handle } = this.ui;
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) { return; }
      event.preventDefault();
      this.stopResize?.();
      const startX = event.clientX, start = this.drawerWidth, room = this.drawerRoom();
      handle.setPointerCapture(event.pointerId);
      this.element.classList.add("is-resizing");
      const move = (each: PointerEvent) => {
        this.applyDrawerWidth(clampDrawerWidth(start + startX - each.clientX, room));
      };
      const stop = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", stop);
        handle.removeEventListener("pointercancel", stop);
        this.stopResize = undefined;
        this.element.classList.remove("is-resizing");
        this.saveDrawerWidth();
        this.requestRender();
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", stop);
      handle.addEventListener("pointercancel", stop);
      this.stopResize = stop;
    });
    handle.addEventListener("dblclick", () => {
      this.applyDrawerWidth(clampDrawerWidth(DRAWER_DEFAULT_WIDTH, this.drawerRoom()));
      this.saveDrawerWidth();
    });
    handle.addEventListener("keydown", (event) => {
      const step = event.key === "ArrowLeft" ? HANDLE_STEP : event.key === "ArrowRight" ? -HANDLE_STEP : 0;
      if (!step) { return; }
      event.preventDefault();
      this.applyDrawerWidth(clampDrawerWidth(this.drawerWidth + step, this.drawerRoom()));
      this.saveDrawerWidth();
    });
  }

  // ------------------------------------------------------------------ relations

  /** Bodies for the document's nodes; a node of a library this profile lacks has no key. */
  private syncBodies(): void {
    const nodes = this.current?.nodes || [];
    const before = this.bodies.map((body) => `${body.key}`).join(",");
    this.byKey = new Map();
    this.bodies = nodes.map((node) => {
      const libraryID = libraryIDOf(node.library);
      const body: Body = { node, key: libraryID === undefined ? undefined : `${libraryID}:${node.itemKey}` };
      if (body.key) { this.byKey.set(body.key, body); }
      return body;
    });
    if (this.bodies.map((body) => `${body.key}`).join(",") !== before) { this.version += 1; }
  }

  /** Forget what was read of cached References; the next draw reads them again. */
  private dropReferences(): void {
    this.readGeneration += 1;
    this.bibliography.clear();
    this.referencesRead.clear();
    this.citedBy.clear();
    this.citedByRead.clear();
    this.version += 1;
  }

  /** The canvas papers' and the selection's cached References, and who cites the selection; local only. */
  private loadRelations(): void {
    this.loadBibliography();
    if (this.selected) { this.loadCitedBy(this.selected); }
  }

  private loadBibliography(): void {
    const wanted = this.onCanvas();
    if (this.selected) { wanted.add(this.selected); }
    const missing = [...wanted].filter((key) => !this.referencesRead.has(key));
    if (!missing.length) { return; }
    // Marked read up front so a redraw meanwhile does not ask again; `undefined`
    // until the answer comes, so the Fetch button does not count it yet.
    for (const key of missing) { this.referencesRead.set(key, undefined); }
    const generation = this.readGeneration;
    void Promise.all(missing.map(async (key) => {
      const item = itemOf(key);
      if (!item?.isRegularItem()) { return; }
      try {
        const { loaded, cited } = await uniConnection.libraryReferences(item);
        if (generation !== this.readGeneration) { return; }
        this.referencesRead.set(key, loaded);
        if (cited.length) { this.bibliography.set(key, new Set(cited)); }
      } catch (error) {
        ztoolkit.log("[uniconnection] reading References failed", error);
      }
    })).then(() => this.relationsArrived(generation));
  }

  private loadCitedBy(key: string): void {
    if (this.citedByRead.has(key)) { return; }
    this.citedByRead.set(key, false);
    const generation = this.readGeneration;
    const item = itemOf(key);
    if (!item?.isRegularItem()) {
      this.citedByRead.set(key, true);
      return;
    }
    void uniConnection.relationsOf(item).then((hits) => {
      if (generation !== this.readGeneration) { return; }
      this.citedByRead.set(key, true);
      if (hits.length) { this.citedBy.set(key, new Set(hits.map((hit) => hit.scopedKey))); }
      this.relationsArrived(generation);
    }, (error) => {
      if (generation === this.readGeneration) { this.citedByRead.set(key, true); }
      ztoolkit.log("[uniconnection] reading citing papers failed", error);
      this.relationsArrived(generation);
    });
  }

  private relationsArrived(generation: number): void {
    if (this.destroyed || generation !== this.readGeneration) { return; }
    this.version += 1;
    this.requestRender();
    this.drawList();
    this.drawFetch();
  }

  /** Canvas papers without saved References: the explicit Fetch button's work. */
  private withoutReferences(): string[] {
    return [...this.onCanvas()].filter((key) => this.referencesRead.get(key) === false && this.host.paper(key));
  }

  private async fetchMissing(keys = this.withoutReferences()): Promise<void> {
    if (this.fetching || !keys.length) { return; }
    const generation = this.generation;
    let failed = 0;
    try {
      for (const [index, key] of keys.entries()) {
        if (this.destroyed || generation !== this.generation) { return; }
        this.fetching = { done: index + 1, total: keys.length };
        this.drawFetch();
        this.drawList();
        const item = itemOf(key);
        if (!item) { continue; }
        try {
          await this.host.fetchReferences(item);
        } catch (error) {
          failed += 1;
          ztoolkit.log("[uniconnection] fetching References failed", error);
        }
      }
    } finally {
      this.fetching = undefined;
      // Re-read every paper: a fetch can add citations in either direction.
      this.dropReferences();
    }
    if (this.destroyed || generation !== this.generation) { return; }
    if (failed) { this.notice(t("fetch-failed", "{ $count } papers' References could not be fetched", { count: failed })); }
    this.draw();
  }

  private relations(selected?: string): CanvasRelations {
    return { nodes: this.onCanvas(), links: this.links, bibliography: this.bibliography, citedBy: this.citedBy, selected };
  }

  /** The node whose relations are drawn: the one under the pointer, else the selected one. */
  private focus(): string | undefined {
    const focus = this.hover ?? this.selected;
    return focus && this.byKey.has(focus) ? focus : undefined;
  }

  /** Papers related to the selected node, and the Related tab's groups; papers this profile lacks are left out. */
  private relatedToSelection(): { marks: Map<string, RelationMark[]>; list: RelatedList } | undefined {
    const focus = this.selected;
    if (!focus) { return undefined; }
    if (this.related?.focus === focus && this.related.version === this.version) { return this.related; }
    const marks = new Map([...relatedMarks(focus, this.relations())].filter(([key]) => this.host.paper(key)));
    this.related = { focus, version: this.version, marks, list: relatedList(marks, this.onCanvas()) };
    return this.related;
  }

  /** The selection's relations are still being read. */
  private readingRelations(): boolean {
    const focus = this.selected;
    if (!focus) { return false; }
    return !this.referencesRead.has(focus) || this.referencesRead.get(focus) === undefined
      || this.citedByRead.get(focus) !== true;
  }

  // ------------------------------------------------------------------ drawing

  private draw(): void {
    if (this.destroyed) { return; }
    this.syncBodies();
    if (this.hover && !this.byKey.has(this.hover)) { this.hover = undefined; }
    if (this.selected && !this.byKey.has(this.selected)) {
      this.selected = undefined;
      this.setTab("all");
    }
    const { empty } = this.ui;
    empty.replaceChildren();
    empty.hidden = Boolean(this.current?.nodes.length);
    if (!this.current) {
      empty.append(this.doc.createTextNode(t("no-canvas", "No project canvas yet.")));
      const create = this.el("span", `${CLASS}__empty-action`, `＋ ${t("new", "New project")}`);
      create.setAttribute("role", "button");
      create.addEventListener("click", () => { void this.createCanvas(); });
      empty.append(this.el("br"), create);
    } else {
      empty.textContent = t("empty", "Drag papers here from the list, or press + on a row. Papers stay where you put them; select one to see how it relates to the others.");
    }
    this.requestRender();
    this.drawList();
    this.drawFetch();
    this.refreshTools();
    this.loadRelations();
  }

  private drawProject(): void {
    this.ui.projectName.textContent = this.current?.name || t("no-project", "No project");
    if (this.menuState?.kind === "projects") { this.drawMenu(); }
  }

  private drawFetch(): void {
    const { fetch } = this.ui;
    if (this.fetching) {
      fetch.hidden = false;
      fetch.classList.add("is-busy");
      fetch.textContent = t("fetching", "Fetching References { $done } / { $total }…", this.fetching);
      return;
    }
    const count = this.withoutReferences().length;
    fetch.classList.remove("is-busy");
    fetch.textContent = t("fetch", "Fetch References ({ $count })", { count });
    fetch.hidden = !count;
  }

  private requestRender(): void {
    if (this.destroyed || this.frame !== undefined) { return; }
    this.frame = this.win.requestAnimationFrame(() => {
      this.frame = undefined;
      this.render();
    });
  }

  private render(): void {
    if (this.destroyed) { return; }
    const { canvas, stage } = this.ui;
    const width = stage.clientWidth, height = stage.clientHeight;
    const ratio = this.win.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) { return; }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!this.current || !this.bodies.length) { return; }
    const camera = this.current.camera;
    const scale = camera.scale;
    ctx.setTransform(ratio * scale, 0, 0, ratio * scale, ratio * camera.x, ratio * camera.y);

    const style = this.win.getComputedStyle(stage);
    const fg = style.color || GREY_FALLBACK;
    const background = style.backgroundColor || "transparent";
    const accent = style.getPropertyValue("--accent-purple").trim() || ACCENT_FALLBACK;
    const paint = (color: CanvasColor) => style.getPropertyValue(PALETTE[color].variable).trim() || PALETTE[color].fallback;
    const font = `${LABEL_PX}px ${style.fontFamily || "sans-serif"}`;
    if (font !== this.labelFont) {
      this.labelFont = font;
      this.labels.clear();
    }

    const focused = this.focus();
    if (!this.edges || this.edges.focus !== focused || this.edges.version !== this.version) {
      this.edges = { focus: focused, version: this.version, edges: canvasEdges(this.relations(focused)) };
    }
    const near = new Set<string>();
    if (focused) {
      near.add(focused);
      for (const edge of this.edges.edges) { near.add(edge.from); near.add(edge.to); }
    }
    const px = 1 / scale;
    const radius = NODE_RADIUS;
    // Labels fade out as the view zooms out, except around the focused paper.
    const fade = this.labelFade();

    // Edges, only the focused paper's: from the citing paper to the cited one.
    ctx.lineCap = "round";
    ctx.strokeStyle = accent;
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = 1.5 * px;
    for (const edge of this.edges.edges) {
      const from = this.byKey.get(edge.from), to = this.byKey.get(edge.to);
      if (!from || !to) { continue; }
      ctx.setLineDash(edge.kind === "bibliography" ? [5 * px, 4 * px] : []);
      const start = this.rim(from.node, to.node, edge.mutual ? 4 * px : 2 * px);
      const end = this.rim(to.node, from.node, 4 * px);
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
      ctx.setLineDash([]);
      this.arrow(ctx, from.node, to.node, px);
      if (edge.mutual) { this.arrow(ctx, to.node, from.node, px); }
    }
    ctx.setLineDash([]);

    // Nodes: filled with their colour, hollow when unmarked.
    for (const body of this.bodies) {
      const { node, key } = body;
      const paper = key ? this.host.paper(key) : undefined;
      const dim = Boolean(focused) && !near.has(key || "");
      ctx.globalAlpha = dim ? 0.3 : 1;
      ctx.beginPath();
      ctx.arc(node.x, node.y, radius, 0, Math.PI * 2);
      if (!paper) {
        ctx.strokeStyle = fg;
        ctx.globalAlpha *= 0.45;
        ctx.lineWidth = 1.2 * px;
        ctx.setLineDash([2 * px, 2 * px]);
        ctx.stroke();
        ctx.setLineDash([]);
        continue;
      }
      if (node.color) {
        ctx.fillStyle = paint(node.color);
        ctx.fill();
      } else {
        ctx.fillStyle = background;
        ctx.fill();
        ctx.strokeStyle = fg;
        ctx.globalAlpha *= 0.55;
        ctx.lineWidth = 1.6 * px;
        ctx.stroke();
      }
      if (key === this.selected || key === this.hover) {
        ctx.globalAlpha = key === this.selected ? 0.8 : 0.4;
        ctx.strokeStyle = accent;
        ctx.lineWidth = 2 * px;
        ctx.beginPath();
        ctx.arc(node.x, node.y, radius + 4 * px, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Labels.
    ctx.font = font;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (const body of this.bodies) {
      const key = body.key || "";
      const related = near.has(key);
      const alpha = related ? 1 : (focused ? 0.25 : 0.8) * fade;
      if (alpha < 0.02) { continue; }
      const { lines } = this.label(ctx, body);
      if (!lines.length) { continue; }
      // Around the focus, labels stay legible however far out the view is.
      const grow = related ? Math.max(1, 11 / (LABEL_PX * scale)) : 1;
      ctx.save();
      ctx.globalAlpha = related && key !== focused ? 0.9 : alpha;
      ctx.fillStyle = fg;
      ctx.translate(body.node.x, body.node.y + radius + 4 * px);
      ctx.scale(grow, grow);
      lines.forEach((line, row) => ctx.fillText(line, 0, row * LABEL_PX * 1.2));
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }

  /** How visible unfocused labels are at the current zoom: 0 far out, 1 from 65% up. */
  private labelFade(): number {
    const scale = this.current?.camera.scale ?? 1;
    return Math.min(1, Math.max(0, (scale - 0.4) / 0.25));
  }

  /** The point on a node's circle facing `toward`, `gap` further out. */
  private rim(node: CanvasNodeDocument, toward: CanvasNodeDocument, gap: number): { x: number; y: number } {
    const dx = toward.x - node.x, dy = toward.y - node.y;
    const distance = Math.hypot(dx, dy) || 1;
    const reach = NODE_RADIUS + gap;
    return { x: node.x + (dx / distance) * reach, y: node.y + (dy / distance) * reach };
  }

  /** An arrowhead at `to`'s rim, pointing from `from`. */
  private arrow(ctx: CanvasRenderingContext2D, from: CanvasNodeDocument, to: CanvasNodeDocument, px: number): void {
    const tip = this.rim(to, from, 3 * px);
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    const size = 8 * px;
    ctx.beginPath();
    ctx.moveTo(tip.x, tip.y);
    ctx.lineTo(tip.x - size * Math.cos(angle - 0.42), tip.y - size * Math.sin(angle - 0.42));
    ctx.lineTo(tip.x - size * Math.cos(angle + 0.42), tip.y - size * Math.sin(angle + 0.42));
    ctx.closePath();
    ctx.fill();
  }

  private label(ctx: CanvasRenderingContext2D, body: Body): Label {
    const id = body.key || `${body.node.library}:${body.node.itemKey}`;
    let label = this.labels.get(id);
    if (!label) {
      const paper = body.key ? this.host.paper(body.key) : undefined;
      const text = paper ? paper.title || paperCredit(paper) || "Untitled" : t("missing", "Not in this library");
      label = wrapLabel(ctx, text, LABEL_WIDTH);
      this.labels.set(id, label);
    }
    return label;
  }

  // ------------------------------------------------------------------ list

  private setTab(tab: ListTab): void {
    if (tab === this.tab) { return; }
    this.tab = tab;
    this.listLimit = LIST_PAGE;
    this.ui.search.value = this.queries[tab];
    this.ui.list.scrollTop = 0;
    this.drawList();
  }

  private drawTabs(related?: { list: RelatedList }): void {
    const { tabs } = this.ui;
    const count = related ? RELATED_GROUPS.reduce((sum, group) => sum + related.list.groups[group].length, 0) : undefined;
    tabs.related.textContent = count === undefined ? t("tab-related", "Related") : `${t("tab-related", "Related")} · ${count}`;
    tabs.all.textContent = `${t("tab-all", "All")} · ${this.scope.length}`;
    for (const [name, element] of Object.entries(tabs) as Array<[ListTab, HTMLElement]>) {
      element.classList.toggle("is-selected", name === this.tab);
      element.setAttribute("aria-selected", String(name === this.tab));
    }
  }

  /** Redraw the list once the current event is handled; one click can change it several ways. */
  private drawList(): void {
    if (this.listQueued || this.destroyed) { return; }
    this.listQueued = true;
    void Promise.resolve().then(() => {
      this.listQueued = false;
      this.drawListNow();
    });
  }

  private drawListNow(): void {
    if (this.destroyed) { return; }
    const { list } = this.ui;
    const related = this.relatedToSelection();
    this.drawTabs(related);
    const scrollTop = list.scrollTop;
    list.replaceChildren();
    const present = this.onCanvas();
    const tokens = searchTokens(this.queries[this.tab]);
    const matches = (paper: HomePaper) => {
      if (!tokens.length) { return true; }
      const text = `${paperCredit(paper)} ${paper.title} ${paper.authors.join(" ")} ${paper.year || ""} ${paper.venue || ""}`.toLowerCase();
      return tokens.every((token) => text.includes(token));
    };
    if (this.tab === "related") {
      this.drawRelated(list, related, present, matches);
    } else {
      this.drawAll(list, related?.marks, present, matches);
    }
    list.scrollTop = scrollTop;
  }

  private sorted(papers: HomePaper[]): HomePaper[] {
    return sortCanvasList(papers, this.listSort, (paper) => ({
      key: keyOf(paper),
      credit: paperCredit(paper),
      title: paper.title,
      year: paper.year,
      dateAdded: paper.dateAdded,
      dateModified: paper.dateModified,
    }), this.links);
  }

  /** Related: the selection's related papers off the canvas, by group; then how many are on it. */
  private drawRelated(
    list: HTMLElement,
    related: { marks: Map<string, RelationMark[]>; list: RelatedList } | undefined,
    present: Set<string>,
    matches: (paper: HomePaper) => boolean,
  ): void {
    if (!related) {
      list.append(this.el("div", `${CLASS}__list-empty`, t("related-none", "Select a paper on the canvas to list the papers it links to, cites and is cited by.")));
      return;
    }
    let shown = 0;
    for (const group of RELATED_GROUPS) {
      const keys = related.list.groups[group];
      if (!keys.length) { continue; }
      const papers = this.sorted(keys.map((key) => this.host.paper(key)).filter((paper): paper is HomePaper => Boolean(paper) && matches(paper!)));
      const folded = this.folded.has(group);
      const heading = this.el("div", `${CLASS}__group`);
      heading.setAttribute("role", "button");
      heading.setAttribute("aria-expanded", String(!folded));
      heading.title = groupHint(group);
      heading.append(
        this.el("span", `${CLASS}__group-chevron`, folded ? "▸" : "▾"),
        this.el("span", `${CLASS}__group-label`, groupLabel(group)),
        this.el("span", `${CLASS}__group-count`, papers.length === keys.length ? `${keys.length}` : `${papers.length} / ${keys.length}`),
      );
      heading.addEventListener("click", () => {
        if (this.folded.has(group)) { this.folded.delete(group); } else { this.folded.add(group); }
        this.drawList();
      });
      list.append(heading);
      if (folded) { continue; }
      for (const paper of papers) {
        list.append(this.row(paper, present, related.marks.get(keyOf(paper)), group));
        shown += 1;
      }
    }
    const selected = this.selected!;
    if (this.referencesRead.get(selected) === false && this.host.paper(selected)) {
      const line = this.el("div", `${CLASS}__list-note`);
      line.append(this.doc.createTextNode(`${t("references-missing", "No References saved for the selected paper.")} `));
      const fetch = this.el("span", `${CLASS}__list-action`, this.fetching ? t("fetching-short", "Fetching…") : t("fetch-one", "Fetch References"));
      fetch.setAttribute("role", "button");
      fetch.title = t("fetch-one-hint", "Ask the providers for this paper's References");
      fetch.addEventListener("click", () => { void this.fetchMissing([selected]); });
      line.append(fetch);
      list.append(line);
    }
    if (this.readingRelations()) {
      list.append(this.el("div", `${CLASS}__list-note`, t("reading", "Reading saved References…")));
    }
    if (related.list.present) {
      const line = this.el("div", `${CLASS}__list-note ${CLASS}__present-count`, t("present-count", "+{ $count } already on canvas", { count: related.list.present }));
      line.title = t("present-count-hint", "Related papers already on the canvas: their lines show while this paper is selected");
      list.append(line);
    }
    if (!shown && !related.list.present && !this.readingRelations()) {
      const any = RELATED_GROUPS.some((group) => related.list.groups[group].length);
      list.append(this.el("div", `${CLASS}__list-empty`, any
        ? t("list-empty", "No paper matches.")
        : t("related-empty", "Nothing related to this paper: no @ link, and no citation in saved References.")));
    }
  }

  /** All: the papers in the tab's scope; related ones carry their marks. */
  private drawAll(
    list: HTMLElement,
    marks: Map<string, RelationMark[]> | undefined,
    present: Set<string>,
    matches: (paper: HomePaper) => boolean,
  ): void {
    const papers = this.sorted(this.scope.filter(matches));
    for (const paper of papers.slice(0, this.listLimit)) { list.append(this.row(paper, present, marks?.get(keyOf(paper)))); }
    if (papers.length > this.listLimit) {
      const more = this.el("div", `${CLASS}__more`, t("show-more", "Show { $count } more", { count: Math.min(LIST_PAGE, papers.length - this.listLimit) }));
      more.setAttribute("role", "button");
      more.addEventListener("click", () => {
        this.listLimit += LIST_PAGE;
        this.drawList();
      });
      list.append(more);
    }
    if (!papers.length) {
      list.append(this.el("div", `${CLASS}__list-empty`, t("list-empty", "No paper matches.")));
    }
  }

  private row(paper: HomePaper, present: Set<string>, marks?: readonly RelationMark[], group?: RelatedGroup): HTMLElement {
    const key = keyOf(paper);
    const element = this.el("div", `${CLASS}__row`);
    element.draggable = Boolean(this.current);
    if (group) { element.classList.add(group === "link" ? "is-solid" : "is-dashed"); }
    const onCanvas = present.has(key);
    element.classList.toggle("is-present", onCanvas);
    element.classList.toggle("is-selected", this.selected === key);
    element.classList.toggle("is-open", this.drawerKey === key);
    const text = this.el("div", `${CLASS}__row-text`);
    if (marks?.length) {
      const badge = this.el("span", `${CLASS}__marks`, marks.map(markLabel).join(" "));
      badge.title = marks.map(markHint).join("\n");
      text.append(badge);
    }
    text.append(this.el("strong", undefined, paperCredit(paper)), this.doc.createTextNode(` ${paper.title || "Untitled"}`));
    text.title = [paperCredit(paper), paper.title, paper.venue].filter(Boolean).join(" · ");
    element.append(text);
    if (onCanvas) {
      const node = this.byKey.get(key)?.node;
      const dot = this.el("span", `${CLASS}__dot`);
      dot.dataset.color = node?.color ? String(node.color) : "none";
      dot.title = `${t("present-hint", "On the canvas")} · ${colorName(node?.color)}`;
      dot.addEventListener("click", (event) => {
        event.stopPropagation();
        this.focusNode(key);
      });
      element.append(dot);
    } else {
      const add = this.el("span", `${CLASS}__add`, "+");
      add.setAttribute("role", "button");
      add.title = this.selected
        ? t("add-beside-hint", "Add to the canvas beside the selected paper")
        : t("add-hint", "Add to the canvas");
      add.addEventListener("click", (event) => {
        event.stopPropagation();
        this.addBeside(key);
      });
      element.append(add);
    }

    element.addEventListener("dragstart", (event) => {
      event.dataTransfer?.setData(DRAG_TYPE, key);
      event.dataTransfer?.setData("text/plain", key);
      if (event.dataTransfer) { event.dataTransfer.effectAllowed = "copy"; }
    });
    element.addEventListener("click", (event) => {
      if (event.ctrlKey || event.metaKey) {
        this.host.reveal(paper.itemID);
        return;
      }
      if (this.byKey.has(key)) { this.focusNode(key); } else { this.openDrawer(key); }
    });
    return element;
  }

  // ------------------------------------------------------------------ menus

  private openProjectMenu(state: ProjectMenuState): void {
    this.menuState = state;
    this.drawMenu();
    const side = this.ui.project.getBoundingClientRect();
    const root = this.element.getBoundingClientRect();
    this.placeMenu(side.left - root.left, side.bottom - root.top + 4, side.width);
    this.ui.project.classList.add("is-open");
    const input = this.ui.menu.querySelector("input") as HTMLInputElement | null;
    if (input) {
      input.focus();
      input.select();
    }
  }

  private openNodeMenu(body: Body, clientX: number, clientY: number): void {
    this.menuState = { kind: "node", key: body.key, node: body.node };
    this.drawMenu();
    const root = this.element.getBoundingClientRect();
    this.placeMenu(clientX - root.left + 10, clientY - root.top + 10);
  }

  /** Show the menu at `x`, `y` within the surface, kept inside it. */
  private placeMenu(x: number, y: number, minWidth?: number): void {
    const { menu } = this.ui;
    menu.hidden = false;
    menu.style.minWidth = minWidth ? `${Math.round(minWidth)}px` : "";
    const root = this.element.getBoundingClientRect();
    const box = menu.getBoundingClientRect();
    menu.style.left = `${Math.round(Math.max(4, Math.min(x, root.width - box.width - 4)))}px`;
    menu.style.top = `${Math.round(Math.max(4, Math.min(y, root.height - box.height - 4)))}px`;
    this.doc.addEventListener("pointerdown", this.closeOutside, true);
  }

  private closeMenu(): void {
    this.doc.removeEventListener("pointerdown", this.closeOutside, true);
    if (!this.menuState) { return; }
    this.menuState = undefined;
    this.ui.menu.hidden = true;
    this.ui.menu.replaceChildren();
    this.ui.project.classList.remove("is-open");
  }

  private drawMenu(): void {
    const state = this.menuState;
    const { menu } = this.ui;
    menu.replaceChildren();
    if (!state) { return; }
    if (state.kind === "projects") { this.drawProjectMenu(state); } else { this.drawNodeMenu(state.node, state.key); }
    menu.dataset.kind = state.kind;
  }

  private drawProjectMenu(state: ProjectMenuState): void {
    const { menu } = this.ui;
    for (const canvas of this.canvases) {
      const row = this.el("div", `${CLASS}__menu-project`);
      row.classList.toggle("is-current", canvas.id === this.current?.id);
      if (state.renaming === canvas.id) {
        const input = this.el("input", `${CLASS}__rename`);
        input.type = "text";
        input.value = canvas.name;
        let done = false;
        const finish = (save: boolean) => {
          if (done) { return; }
          done = true;
          if (save) { this.rename(canvas.id, input.value); }
          if (this.menuState?.kind === "projects") { this.openProjectMenu({ kind: "projects" }); }
        };
        input.addEventListener("keydown", (event) => {
          if (event.key === "Enter") { event.preventDefault(); finish(true); }
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(false); }
        });
        input.addEventListener("blur", () => finish(true));
        row.append(input);
      } else if (state.confirming === canvas.id) {
        row.classList.add("is-confirming");
        row.append(this.el("span", `${CLASS}__menu-label`, t("delete-confirm", "Delete “{ $name }”?", { name: canvas.name })));
        const yes = this.menuButton(t("delete", "Delete"), "is-danger", () => {
          this.closeMenu();
          this.removeCanvas(canvas.id);
        });
        const no = this.menuButton(t("cancel", "Cancel"), "", () => this.openProjectMenu({ kind: "projects" }));
        row.append(yes, no);
      } else {
        row.append(
          this.el("span", `${CLASS}__check`, canvas.id === this.current?.id ? "✓" : ""),
          this.el("span", `${CLASS}__menu-label`, canvas.name),
        );
        const rename = this.menuButton("✎", "is-icon", () => this.openProjectMenu({ kind: "projects", renaming: canvas.id }));
        rename.title = t("rename", "Rename");
        const remove = this.menuButton("🗑", "is-icon", () => this.openProjectMenu({ kind: "projects", confirming: canvas.id }));
        remove.title = t("delete-hint", "Delete this project canvas (the papers stay in Zotero)");
        row.append(rename, remove);
        row.addEventListener("click", () => {
          this.closeMenu();
          this.choose(canvas.id);
        });
      }
      menu.append(row);
    }
    if (this.canvases.length) { menu.append(this.el("div", `${CLASS}__menu-separator`)); }
    menu.append(this.menuItem(`＋ ${t("new", "New project")}`, () => { void this.createCanvas(); }));
  }

  private drawNodeMenu(node: CanvasNodeDocument, key?: string): void {
    const { menu } = this.ui;
    const paper = key ? this.host.paper(key) : undefined;
    if (key && paper) {
      const head = this.el("div", `${CLASS}__menu-head`);
      const credit = paperCredit(paper);
      if (credit) { head.append(this.el("div", `${CLASS}__menu-credit`, credit)); }
      head.append(this.el("div", `${CLASS}__menu-title`, paper.title || "Untitled"));
      menu.append(head);
      const colors = this.el("div", `${CLASS}__menu-colors`);
      colors.append(this.swatches(node));
      menu.append(colors);
      let files = { hasPDF: false, hasRaw: false, hasCanvas: false };
      try {
        files = this.host.files(key);
      } catch (error) {
        ztoolkit.log("[uniconnection] reading attachments failed", error);
      }
      const opens = this.el("div", `${CLASS}__menu-opens`);
      const open = (label: string, title: string, run: () => void) => {
        const button = this.menuButton(label, "is-open-target", () => {
          this.closeMenu();
          run();
        });
        button.title = title;
        opens.append(button);
      };
      if (files.hasPDF) { open("PDF", t("open-pdf-hint", "Open the PDF"), () => this.host.open(key, "pdf")); }
      if (files.hasRaw) { open("Raw", t("open-raw-hint", "Open the Raw Markdown"), () => this.host.open(key, "raw")); }
      open(files.hasCanvas ? "Canvas" : "+ Canvas", files.hasCanvas
        ? t("open-canvas-hint", "Open the Canvas")
        : t("create-canvas-hint", "Create an empty Canvas for this paper and open it"), () => this.host.open(key, "canvas"));
      open("⌖", t("reveal-hint", "Show in the library"), () => this.host.open(key, "library"));
      menu.append(opens, this.el("div", `${CLASS}__menu-separator`));
      menu.append(this.menuItem(t("copy-title", "Copy title"), () => this.copy(paper.title || credit)));
      menu.append(this.menuItem(t("copy-link", "Copy UniZero link"), () => {
        const { libraryID, itemKey } = splitKey(key);
        const uri = serializeLinkTarget({ kind: "paper", libraryID, itemKey, action: "detail" });
        this.copy(`[${(paper.title || credit || itemKey).replace(/[[\]]/g, "")}](${uri})`);
      }));
      menu.append(this.el("div", `${CLASS}__menu-separator`));
    } else {
      menu.append(this.el("div", `${CLASS}__menu-head`, `${t("missing", "Not in this library")} · ${node.library} · ${node.itemKey}`));
    }
    const remove = this.menuItem(t("remove", "Remove from canvas"), () => this.removeNode(node));
    remove.classList.add("is-danger");
    remove.title = t("remove-hint", "Remove from the canvas (the paper stays in Zotero)");
    menu.append(remove);
  }

  private menuItem(label: string, run: () => void): HTMLElement {
    const item = this.el("div", `${CLASS}__menu-item`, label);
    item.setAttribute("role", "menuitem");
    item.addEventListener("click", (event) => {
      event.stopPropagation();
      this.closeMenu();
      run();
    });
    return item;
  }

  private menuButton(label: string, modifier: string, run: () => void): HTMLElement {
    const button = this.el("span", `${CLASS}__menu-button ${modifier}`.trim(), label);
    button.setAttribute("role", "button");
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      run();
    });
    return button;
  }

  private copy(text: string): void {
    if (!text) { return; }
    try {
      new ztoolkit.Clipboard().addText(text, "text/unicode").copy();
      this.notice(t("copied", "Copied"), 1800);
    } catch (error) {
      this.failed(error);
    }
  }

  // ------------------------------------------------------------------ camera and pointer

  private wireStage(): void {
    const { stage, canvas } = this.ui;
    stage.addEventListener("dragover", (event) => {
      if (!this.current || !event.dataTransfer?.types.includes(DRAG_TYPE)) { return; }
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    });
    stage.addEventListener("drop", (event) => {
      const key = event.dataTransfer?.getData(DRAG_TYPE);
      if (!key || !this.current) { return; }
      event.preventDefault();
      this.addPaper(key, this.toWorld(event.clientX, event.clientY));
    });
    canvas.addEventListener("wheel", (event) => {
      if (!this.current) { return; }
      event.preventDefault();
      this.closeMenu();
      // Wheel or pinch zooms around the pointer, as in Obsidian's graph view.
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      const camera = this.current.camera;
      const rect = stage.getBoundingClientRect();
      const px = event.clientX - rect.left, py = event.clientY - rect.top;
      const scale = clampScale(camera.scale * Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.0015)));
      camera.x = px - ((px - camera.x) * scale) / camera.scale;
      camera.y = py - ((py - camera.y) * scale) / camera.scale;
      camera.scale = scale;
      this.requestRender();
      this.changed();
    }, { passive: false });
    canvas.addEventListener("pointerdown", (event) => this.press(event));
    canvas.addEventListener("pointermove", (event) => {
      if (event.buttons) { return; }
      this.setHover(this.bodyAt(event.clientX, event.clientY)?.key);
    });
    canvas.addEventListener("pointerleave", () => this.setHover(undefined));
    canvas.addEventListener("contextmenu", (event) => {
      const body = this.bodyAt(event.clientX, event.clientY);
      if (!body) { return; }
      event.preventDefault();
      if (body.key) { this.select(body.key); }
      this.openNodeMenu(body, event.clientX, event.clientY);
    });
    stage.addEventListener("keydown", (event) => {
      const body = this.selected ? this.byKey.get(this.selected) : undefined;
      if ((event.key === "Delete" || event.key === "Backspace") && body) {
        event.preventDefault();
        this.closeMenu();
        this.removeNode(body.node);
      } else if (event.key === "Escape") {
        if (this.menuState) { this.closeMenu(); } else { this.select(undefined); }
      }
    });
  }

  /** Press on the canvas: drag a node, or pan; a press without moving is a click. */
  private press(event: PointerEvent): void {
    if (event.button !== 0 || !this.current) { return; }
    const { canvas, stage } = this.ui;
    stage.focus();
    this.closeMenu();
    const camera = this.current.camera;
    const body = this.bodyAt(event.clientX, event.clientY);
    const startX = event.clientX, startY = event.clientY, fromX = camera.x, fromY = camera.y;
    const grab = body ? this.toWorld(startX, startY) : undefined;
    const offset = body && grab ? { x: body.node.x - grab.x, y: body.node.y - grab.y } : { x: 0, y: 0 };
    let moved = false;
    canvas.setPointerCapture(event.pointerId);
    const move = (each: PointerEvent) => {
      if (!moved && Math.hypot(each.clientX - startX, each.clientY - startY) < DRAG_SLOP) { return; }
      moved = true;
      if (body) {
        const point = this.toWorld(each.clientX, each.clientY);
        body.node.x = point.x + offset.x;
        body.node.y = point.y + offset.y;
      } else {
        camera.x = fromX + each.clientX - startX;
        camera.y = fromY + each.clientY - startY;
      }
      this.requestRender();
    };
    const up = (each: PointerEvent) => {
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", up);
      if (moved) {
        if (body) {
          body.node.x = Math.round(body.node.x);
          body.node.y = Math.round(body.node.y);
        }
        this.changed();
        this.requestRender();
        return;
      }
      if (!body) {
        this.select(undefined);
        return;
      }
      this.select(body.key);
      // A paper this library lacks has no page: its menu offers removing it.
      if (each.type === "pointerup" && !(body.key && this.host.paper(body.key))) {
        this.openNodeMenu(body, each.clientX, each.clientY);
      }
    };
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
  }

  private setHover(key?: string): void {
    if (key === this.hover) { return; }
    this.hover = key;
    this.ui.canvas.classList.toggle("is-pointing", Boolean(key));
    const paper = key ? this.host.paper(key) : undefined;
    this.ui.canvas.title = paper ? [paperCredit(paper), paper.title, paper.venue].filter(Boolean).join("\n") : "";
    // Leaving a node keeps its passages unfolded, so the pointer can move on to the drawer.
    if (key && this.drawerKey !== undefined) { this.host.peekPaper(key); }
    this.requestRender();
  }

  /** The node under a screen point, its dot or its title, topmost first. */
  private bodyAt(clientX: number, clientY: number): Body | undefined {
    if (!this.current) { return undefined; }
    const point = this.toWorld(clientX, clientY);
    const scale = this.current.camera.scale;
    const slack = 5 / scale;
    const labels = this.labelFade() > 0.3;
    for (let index = this.bodies.length - 1; index >= 0; index -= 1) {
      const body = this.bodies[index];
      const dx = point.x - body.node.x, dy = point.y - body.node.y;
      if (Math.hypot(dx, dy) <= NODE_RADIUS + slack) { return body; }
      const label = labels ? this.labels.get(body.key || `${body.node.library}:${body.node.itemKey}`) : undefined;
      const below = dy - NODE_RADIUS;
      if (label && Math.abs(dx) <= label.width / 2 + slack && below >= 0 && below <= label.lines.length * LABEL_PX * 1.2 + 4 / scale) {
        return body;
      }
    }
    return undefined;
  }

  private toWorld(clientX: number, clientY: number): { x: number; y: number } {
    const camera = this.current?.camera || { x: 0, y: 0, scale: 1 };
    const rect = this.ui.stage.getBoundingClientRect();
    return { x: (clientX - rect.left - camera.x) / camera.scale, y: (clientY - rect.top - camera.y) / camera.scale };
  }

  private stageCentre(): { x: number; y: number } {
    const rect = this.ui.stage.getBoundingClientRect();
    return this.toWorld(rect.left + rect.width / 2, rect.top + rect.height / 2);
  }

  /** An empty canvas: the origin in the middle. */
  private centreCamera(): void {
    if (!this.current) { return; }
    const { stage } = this.ui;
    this.current.camera = { x: Math.round(stage.clientWidth / 2), y: Math.round(stage.clientHeight / 2), scale: 1 };
    this.requestRender();
  }

  private fit(): void {
    if (!this.current) { return; }
    const { stage } = this.ui;
    this.current.camera = fitCamera(this.bodies.map((body) => body.node), stage.clientWidth, stage.clientHeight);
    this.requestRender();
    this.changed();
  }

  /** Select a node and bring it to the middle of the canvas. */
  private focusNode(key: string): void {
    const body = this.byKey.get(key);
    if (!body || !this.current) { return; }
    const { stage } = this.ui;
    const camera = this.current.camera;
    camera.x = stage.clientWidth / 2 - body.node.x * camera.scale;
    camera.y = stage.clientHeight / 2 - body.node.y * camera.scale;
    this.changed();
    this.select(key);
  }

  // ------------------------------------------------------------------ shared

  private el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
    const element = this.doc.createElementNS(XHTML, tag) as HTMLElementTagNameMap[K];
    if (className) { element.className = className; }
    if (text !== undefined) { element.textContent = text; }
    return element;
  }

  /** A passing message over the canvas; errors stay longer than confirmations. */
  private notice(text: string, ms = NOTICE_MS): void {
    const { notice } = this.ui;
    if (this.noticeTimer) { clearTimeout(this.noticeTimer); }
    this.noticeTimer = undefined;
    notice.textContent = text;
    notice.hidden = !text;
    if (text) {
      this.noticeTimer = setTimeout(() => {
        this.noticeTimer = undefined;
        notice.hidden = true;
      }, ms);
    }
  }

  private failed(error: unknown): void {
    ztoolkit.log("[uniconnection] project canvas failed", error);
    this.notice(t("failed", "Could not save the project canvas: { $error }", { error: String((error as Error)?.message || error) }));
  }
}

const SWATCH_COLORS = CANVAS_COLORS.map((color) =>
  `  .${CLASS}__swatch[data-color="${color}"], .${CLASS}__dot[data-color="${color}"] { background: var(${PALETTE[color].variable}, ${PALETTE[color].fallback}); border-color: transparent; }`).join("\n");

export const PROJECT_CANVAS_CSS = `
  .${CLASS} {
    --unizero-drawer-width: ${DRAWER_DEFAULT_WIDTH}px;
    position: relative;
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: minmax(220px, 300px) minmax(0, 1fr);
    gap: ${GRID_GAP}px;
  }
  /* The drawer keeps its width; the canvas gives way, down to what the window allows. */
  .${CLASS}.is-drawer-open {
    grid-template-columns: minmax(220px, 300px) minmax(0, 1fr) max(280px, min(var(--unizero-drawer-width), calc(100% - 560px)));
  }
  .${CLASS}.is-resizing { cursor: col-resize; user-select: none; }
  .${CLASS}.is-resizing .${CLASS}__drawer { animation: none; }
  .${CLASS}[hidden] { display: none; }
  .${CLASS}__drawer {
    position: relative;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--material-border, rgb(128 128 128 / 30%));
    border-radius: 6px;
    background: var(--material-background, Canvas);
    animation: ${CLASS}-drawer-in 140ms ease-out;
  }
  .${CLASS}__drawer[hidden] { display: none; }
  @keyframes ${CLASS}-drawer-in {
    from { opacity: 0; transform: translateX(24px); }
    to { opacity: 1; transform: none; }
  }
  .${CLASS}__drawer-handle {
    position: absolute;
    top: 0;
    bottom: 0;
    left: -${GRID_GAP}px;
    width: ${GRID_GAP}px;
    z-index: 2;
    cursor: col-resize;
    outline: none;
  }
  .${CLASS}__drawer-handle::after {
    content: "";
    position: absolute;
    top: 30%;
    bottom: 30%;
    left: ${GRID_GAP / 2 - 1}px;
    width: 2px;
    border-radius: 1px;
    background: var(--accent-blue, #4a8fe0);
    opacity: 0;
    transition: opacity 120ms;
  }
  .${CLASS}__drawer-handle:hover::after, .${CLASS}__drawer-handle:focus-visible::after,
  .${CLASS}.is-resizing .${CLASS}__drawer-handle::after { opacity: 0.8; top: 0; bottom: 0; }
  .${CLASS}__drawer-close {
    position: absolute;
    top: 6px;
    right: 8px;
    z-index: 1;
    padding: 0 6px;
    border-radius: 4px;
    font-size: 1.2em;
    line-height: 1.3;
    cursor: pointer;
    opacity: 0.6;
  }
  .${CLASS}__drawer-close:hover { opacity: 1; background: rgb(128 128 128 / 20%); }
  .${CLASS}__drawer-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 10px 10px 10px;
  }
  /* Room for the close button beside the title. */
  .${CLASS}__drawer-body > :first-child { padding-right: 24px; }
  .${CLASS}__tools { display: inline-flex; align-items: center; gap: 4px; margin-left: 4px; }
  .${CLASS}__tool-add {
    padding: 0 6px;
    border-radius: 3px;
    border: 1px solid rgb(128 128 128 / 40%);
    font-size: 0.8em;
    line-height: 1.6;
    cursor: pointer;
    user-select: none;
    white-space: nowrap;
  }
  .${CLASS}__tool-add:hover { background: rgb(128 128 128 / 18%); }
  .${CLASS}__swatches { display: inline-flex; align-items: center; gap: 3px; }
  .${CLASS}__swatch {
    box-sizing: border-box;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    border: 1.5px solid rgb(128 128 128 / 60%);
    cursor: pointer;
  }
  .${CLASS}__swatch[data-color="none"] {
    background: linear-gradient(135deg, transparent 44%, rgb(128 128 128 / 70%) 44% 56%, transparent 56%);
  }
  .${CLASS}__swatch:hover { transform: scale(1.15); }
  .${CLASS}__swatch.is-current { box-shadow: 0 0 0 2px var(--material-background, Canvas), 0 0 0 3.5px var(--fill-secondary, rgb(128 128 128 / 80%)); }
${SWATCH_COLORS}
  .${CLASS}__side {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-height: 0;
    border: 1px solid var(--material-border, rgb(128 128 128 / 30%));
    border-radius: 6px;
    padding: 6px 4px 4px;
  }
  .${CLASS}__project {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 2px;
    padding: 4px 8px;
    border-radius: 5px;
    font-weight: 600;
    cursor: pointer;
    user-select: none;
  }
  .${CLASS}__project:hover, .${CLASS}__project.is-open { background: var(--fill-quinary, rgb(128 128 128 / 12%)); }
  .${CLASS}__project-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .${CLASS}__chevron { opacity: 0.55; font-size: 0.85em; }
  .${CLASS}__tabs {
    display: flex;
    margin: 0 2px;
    border: 1px solid rgb(128 128 128 / 35%);
    border-radius: 5px;
    overflow: hidden;
  }
  .${CLASS}__tab { flex: 1; padding: 2px 8px; text-align: center; white-space: nowrap; cursor: pointer; user-select: none; }
  .${CLASS}__tab + .${CLASS}__tab { border-left: 1px solid rgb(128 128 128 / 35%); }
  .${CLASS}__tab:hover { background: rgb(128 128 128 / 15%); }
  .${CLASS}__tab.is-selected { background: var(--accent-blue, #4a8fe0); color: #fff; }
  .${CLASS}__toolbar { display: flex; gap: 4px; margin: 0 2px; min-width: 0; }
  .${CLASS}__search, .${CLASS}__sort {
    padding: 3px 6px;
    border-radius: 4px;
    border: 1px solid var(--material-border, rgb(128 128 128 / 35%));
    background: var(--material-background, transparent);
    color: inherit;
  }
  .${CLASS}__search { flex: 1; min-width: 0; }
  .${CLASS}__sort { flex: none; max-width: 45%; }
  .${CLASS}__list { flex: 1; min-height: 0; overflow-y: auto; }
  .${CLASS}__list-empty { margin: 8px; opacity: 0.7; }
  .${CLASS}__list-note { margin: 6px 8px; font-size: 0.9em; opacity: 0.7; }
  .${CLASS}__list-action { margin-left: 2px; text-decoration: underline; cursor: pointer; }
  .${CLASS}__more { margin: 8px 6px; text-align: center; cursor: pointer; opacity: 0.75; }
  .${CLASS}__group {
    display: flex;
    align-items: baseline;
    gap: 6px;
    margin: 6px 2px 2px;
    padding: 1px 4px;
    border-radius: 3px;
    font-weight: 600;
    cursor: pointer;
    user-select: none;
  }
  .${CLASS}__group:hover { background: var(--fill-quinary, rgb(128 128 128 / 10%)); }
  .${CLASS}__group-chevron { width: 10px; opacity: 0.6; }
  .${CLASS}__group-count { font-weight: normal; opacity: 0.65; }
  .${CLASS}__row {
    display: flex;
    gap: 6px;
    align-items: flex-start;
    padding: 4px 6px;
    border-left: 2px solid transparent;
    border-radius: 3px;
    cursor: grab;
  }
  .${CLASS}__row:hover { background: var(--fill-quinary, rgb(128 128 128 / 10%)); }
  .${CLASS}__row.is-open { background: var(--fill-quarternary, rgb(128 128 128 / 18%)); }
  .${CLASS}__row.is-selected { background: var(--fill-quarternary, rgb(128 128 128 / 24%)); }
  .${CLASS}__row.is-present .${CLASS}__row-text { opacity: 0.6; }
  .${CLASS}__row.is-solid { border-left: 2px solid rgb(128 128 128 / 65%); }
  .${CLASS}__row.is-dashed { border-left: 2px dashed rgb(128 128 128 / 65%); }
  .${CLASS}__row-text {
    flex: 1;
    min-width: 0;
    line-height: 1.35;
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    overflow: hidden;
  }
  .${CLASS}__marks {
    margin-right: 4px;
    padding: 0 4px;
    border-radius: 3px;
    background: rgb(128 128 128 / 16%);
    font-size: 0.85em;
    white-space: nowrap;
  }
  .${CLASS}__add { flex: none; width: 18px; text-align: center; border-radius: 3px; cursor: pointer; opacity: 0.7; }
  .${CLASS}__add:hover { opacity: 1; background: rgb(128 128 128 / 20%); }
  .${CLASS}__dot {
    flex: none;
    box-sizing: border-box;
    width: 10px;
    height: 10px;
    margin: 4px 4px 0;
    border-radius: 50%;
    border: 1.5px solid rgb(128 128 128 / 70%);
    cursor: pointer;
  }
  .${CLASS}__stage {
    position: relative;
    overflow: hidden;
    min-width: 0;
    min-height: 0;
    border: 1px solid var(--material-border, rgb(128 128 128 / 30%));
    border-radius: 6px;
    outline: none;
    background: var(--material-background, Canvas);
  }
  .${CLASS}__graph { position: absolute; inset: 0; width: 100%; height: 100%; display: block; cursor: grab; }
  .${CLASS}__graph:active { cursor: grabbing; }
  .${CLASS}__graph.is-pointing { cursor: pointer; }
  .${CLASS}__controls { position: absolute; right: 10px; bottom: 10px; display: flex; gap: 4px; }
  .${CLASS}__control, .${CLASS}__fetch {
    padding: 2px 8px;
    border-radius: 5px;
    background: color-mix(in srgb, var(--material-background, Canvas) 80%, transparent);
    border: 1px solid var(--material-border, rgb(128 128 128 / 30%));
    cursor: pointer;
    user-select: none;
    opacity: 0.7;
  }
  .${CLASS}__control:hover, .${CLASS}__fetch:hover { opacity: 1; }
  .${CLASS}__fetch { position: absolute; right: 10px; top: 10px; font-size: 0.9em; white-space: nowrap; }
  .${CLASS}__fetch.is-busy { cursor: default; }
  .${CLASS}__fetch[hidden], .${CLASS}__notice[hidden], .${CLASS}__menu[hidden], .${CLASS}__empty[hidden] { display: none; }
  .${CLASS}__notice {
    position: absolute;
    left: 10px;
    bottom: 10px;
    max-width: 70%;
    padding: 4px 10px;
    border-radius: 5px;
    background: var(--material-background, Canvas);
    border: 1px solid var(--material-border, rgb(128 128 128 / 30%));
    box-shadow: 0 2px 8px rgb(0 0 0 / 20%);
  }
  .${CLASS}__empty {
    position: absolute;
    left: 50%;
    top: 45%;
    transform: translate(-50%, -50%);
    max-width: 26em;
    text-align: center;
    line-height: 1.6;
    opacity: 0.65;
  }
  .${CLASS}__empty-action { display: inline-block; margin-top: 6px; padding: 2px 10px; border-radius: 5px; border: 1px solid rgb(128 128 128 / 40%); cursor: pointer; }
  .${CLASS}__empty-action:hover { background: rgb(128 128 128 / 15%); }
  .${CLASS}__menu {
    position: absolute;
    z-index: 10;
    min-width: 200px;
    max-width: 340px;
    max-height: 70%;
    overflow-y: auto;
    padding: 4px;
    border-radius: 7px;
    background: var(--material-background, Canvas);
    border: 1px solid var(--material-border, rgb(128 128 128 / 35%));
    box-shadow: 0 6px 20px rgb(0 0 0 / 25%);
  }
  .${CLASS}__menu-project, .${CLASS}__menu-item {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 6px;
    border-radius: 4px;
    cursor: pointer;
  }
  .${CLASS}__menu-project:hover, .${CLASS}__menu-item:hover { background: var(--fill-quinary, rgb(128 128 128 / 14%)); }
  .${CLASS}__menu-project.is-confirming { cursor: default; background: color-mix(in srgb, var(--accent-red, #db2c3a) 10%, transparent); }
  .${CLASS}__check { width: 1em; flex: none; color: var(--accent-purple, ${ACCENT_FALLBACK}); }
  .${CLASS}__menu-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .${CLASS}__menu-project.is-current .${CLASS}__menu-label { font-weight: 600; }
  .${CLASS}__menu-button { padding: 0 6px; border-radius: 4px; cursor: pointer; user-select: none; white-space: nowrap; }
  .${CLASS}__menu-button:hover { background: rgb(128 128 128 / 20%); }
  .${CLASS}__menu-button.is-icon { opacity: 0; }
  .${CLASS}__menu-project:hover .${CLASS}__menu-button.is-icon { opacity: 0.65; }
  .${CLASS}__menu-project .${CLASS}__menu-button.is-icon:hover { opacity: 1; }
  .${CLASS}__menu-button.is-danger, .${CLASS}__menu-item.is-danger { color: var(--accent-red, #db2c3a); }
  .${CLASS}__rename {
    flex: 1;
    min-width: 0;
    padding: 2px 4px;
    border-radius: 4px;
    border: 1px solid var(--accent-purple, ${ACCENT_FALLBACK});
    background: transparent;
    color: inherit;
    font: inherit;
  }
  .${CLASS}__menu-separator { height: 1px; margin: 4px 2px; background: var(--material-border, rgb(128 128 128 / 25%)); }
  .${CLASS}__menu-head { padding: 4px 6px 6px; line-height: 1.35; }
  .${CLASS}__menu-credit { font-weight: 600; }
  .${CLASS}__menu-title { opacity: 0.85; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
  .${CLASS}__menu-colors { padding: 0 6px 6px; }
  .${CLASS}__menu-opens { display: flex; flex-wrap: wrap; gap: 4px; padding: 0 4px 4px; }
  .${CLASS}__menu-button.is-open-target {
    padding: 1px 8px;
    border: 1px solid color-mix(in srgb, var(--accent-purple, ${ACCENT_FALLBACK}) 45%, transparent);
  }
`;
