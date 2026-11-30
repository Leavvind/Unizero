/**
 * Project canvas: a surface of the Uniconnection tab (docs/UNICONNECTION.md §4.3).
 *
 * Left, the project picker and the papers in the tab's library / collection scope;
 * right, a graph view in the manner of Obsidian's: each paper a dot with its title
 * below, laid out by a force simulation the user can drag nodes in. Dropping a paper
 * onto the graph (or its `+`) also brings the papers its Raw / Canvas links to, and
 * those whose Raw / Canvas link to it. Hovering or selecting a node emphasises its
 * relations: solid for Raw / Canvas links, dashed for citations found only in cached
 * provider References; the list then highlights what the selection cites that is not
 * on the canvas yet. Clicking a node (or a paper in the list) opens a drawer at the
 * right with the paper's page, drawn by the tab, its References / Citations folded;
 * hovering another node unfolds what the page says of that paper, until the pointer
 * reaches another node. Clicking the
 * background or Escape closes it. Papers off the canvas that a canvas paper's Raw /
 * Canvas links with (written after it was added, say) show as ghosts beside it: a
 * dashed ring and faint label, never saved; clicking one adds it as dropping would.
 * A paper removed from the canvas is not offered again until the canvas is reopened. Right-clicking a node opens its menu: the PDF, Raw, Canvas, copying its
 * title or link, removing it.
 *
 * The canvas is the user's own document (src/projects/projectCanvasStore.ts). Drawing
 * reads only local state: the Raw / Canvas link index the tab has loaded and the
 * References cache through UniConnection. Providers are asked only from the explicit
 * "Fetch References" button. No Zotero item is changed, except that "+ Canvas" makes
 * a paper's Canvas attachment, as on the paper page.
 *
 * Listeners are on elements this surface owns, except the document listener that
 * closes an open menu, which is removed with the menu; `destroy` cancels the frame,
 * the resize observer and the timers, and flushes the pending save.
 */

import { serializeLinkTarget } from "@unizero/links";
import { uniConnection } from "../modules/uniConnection";
import { libraryScope } from "../zotero/libraryScope";
import { projectCanvasStore } from "../projects/projectCanvasStore";
import {
  CANVAS_LIST_SORTS,
  canvasEdges,
  clampScale,
  fitCamera,
  ForceLayout,
  ghostPapers,
  ghostPlaces,
  layoutPairs,
  linkedPapers,
  listHighlights,
  MAX_CANVAS_NODES,
  nodeRadius,
  ringPlaces,
  sortCanvasList,
  type CanvasEdge,
  type CanvasEdgeKind,
  type CanvasLibraryScope,
  type CanvasListSort,
  type CanvasNodeDocument,
  type CanvasPair,
  type CanvasRelations,
  type GhostPaper,
  type LayoutBody,
  type ProjectCanvasDocument,
} from "../projects/projectCanvasModel";
import { paperCredit, searchTokens, type HomePaper } from "./unizeroHomeModel";
import { XHTML, localizer } from "./xhtml";

const t = localizer("canvas");

const CLASS = "unizero-canvas";
const DRAG_TYPE = "application/x-unizero-paper";
const SAVE_DELAY_MS = 600;
const NOTICE_MS = 6000;
const LIST_PAGE = 400;
/** At most this many ghosts (link partners off the canvas) are drawn at once. */
const MAX_GHOSTS = 60;
/** A press that moves less than this (screen px) is a click, not a drag. */
const DRAG_SLOP = 4;
/** Label font size and wrap width, in canvas units. */
const LABEL_PX = 12;
const LABEL_WIDTH = 170;
const ACCENT_FALLBACK = "#8b6cef";

export type CanvasOpenTarget = "pdf" | "raw" | "canvas" | "library";

export interface ProjectCanvasHost {
  win: Window;
  /** A library paper's summary, or undefined when it is not a live regular item. */
  paper(key: string): HomePaper | undefined;
  /** What the paper has to open; read when its menu opens. */
  files(key: string): { hasPDF: boolean; hasRaw: boolean; hasCanvas: boolean };
  /** Open the paper's PDF, Raw, Canvas (made on demand), or show it in the library. */
  open(key: string, target: CanvasOpenTarget): void;
  /** Draw the paper's page into the drawer's `container`; moving to a related paper stays there. */
  showPaper(key: string, container: HTMLElement): void;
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
  drawerBody: HTMLElement;
}

interface Body extends LayoutBody {
  node: CanvasNodeDocument;
  /** Undefined for a node of a library this profile lacks. */
  key?: string;
}

/** What the open project menu shows: a row being renamed or asking to confirm deletion. */
type ProjectMenuState = { kind: "projects"; renaming?: string; confirming?: string };
type MenuState = ProjectMenuState | { kind: "node"; key?: string; body: Body };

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

/** Up to two lines no wider than `width`; breaks at spaces where it can, anywhere in CJK text. */
function wrapLabel(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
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
  return lines;
}

export class ProjectCanvas {
  public readonly element: HTMLElement;
  private readonly win: Window;
  private readonly doc: Document;
  private readonly ui: CanvasUI;
  private canvases: ProjectCanvasDocument[] = [];
  private current?: ProjectCanvasDocument;
  private bodies: Body[] = [];
  private bodyOf = new Map<CanvasNodeDocument, Body>();
  private byKey = new Map<string, Body>();
  private degree = new Map<string, number>();
  private layout = new ForceLayout();
  /** The simulation moved nodes since the positions were last saved. */
  private layoutMoved = false;
  /** Springs' signature, to tell when relations changed. */
  private springSignature = "";
  /** Settle the layout once the next References read lands (after a fetch). */
  private reheatOnRead = false;
  private scope: HomePaper[] = [];
  private links: CanvasPair[] = [];
  private bibliography = new Map<string, Set<string>>();
  /** Papers whose References were asked for: whether something is cached (undefined: not answered yet). */
  private referencesRead = new Map<string, boolean | undefined>();
  private selected?: string;
  private hover?: string;
  private edges?: { focus?: string; edges: CanvasEdge[] };
  /** Raw / Canvas link partners of canvas papers that are not on it: drawn faint, a click adds them. */
  private ghosts: GhostPaper[] = [];
  /** Where each ghost was last drawn, for hit-testing. */
  private ghostPoints = new Map<string, { x: number; y: number }>();
  /** Papers removed from this canvas since it was shown: not offered again as ghosts. */
  private hidden = new Set<string>();
  private labels = new Map<string, string[]>();
  private labelFont = "";
  private query = "";
  private listSort: CanvasListSort = "author";
  private listLimit = LIST_PAGE;
  private menuState?: MenuState;
  /** The paper the drawer shows, while it is open. */
  private drawerKey?: string;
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
    const search = el("input", `${CLASS}__search`);
    search.type = "search";
    search.placeholder = t("search", "Search papers; drag one onto the canvas");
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
    side.append(project, toolbar, list);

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
    const close = el("span", `${CLASS}__drawer-close`, "×");
    close.setAttribute("role", "button");
    close.title = t("drawer-close-hint", "Close the paper's page");
    const drawerBody = el("div", `${CLASS}__drawer-body`);
    drawer.append(close, drawerBody);

    const menu = el("div", `${CLASS}__menu`);
    menu.hidden = true;
    root.append(side, stage, drawer, menu);
    parent.append(root);
    this.element = root;
    this.ui = { project, projectName, search, sort, list, stage, canvas, fetch, notice, empty, menu, drawer, drawerBody };

    project.addEventListener("click", () => {
      if (this.menuState?.kind === "projects") { this.closeMenu(); } else { this.openProjectMenu({ kind: "projects" }); }
    });
    project.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        this.openProjectMenu({ kind: "projects" });
      }
    });
    fit.addEventListener("click", () => { this.fit(); });
    fetch.addEventListener("click", () => { void this.fetchMissing(); });
    search.addEventListener("input", () => {
      this.query = search.value;
      this.listLimit = LIST_PAGE;
      this.drawList();
    });
    sort.addEventListener("change", () => {
      this.listSort = sort.value as CanvasListSort;
      this.listLimit = LIST_PAGE;
      this.ui.list.scrollTop = 0;
      this.drawList();
    });
    close.addEventListener("click", () => this.select(undefined));
    drawer.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !event.defaultPrevented) { this.select(undefined); }
    });
    menu.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        this.closeMenu();
      }
    });
    this.wireStage();
    const Observer = (this.win as any).ResizeObserver as typeof ResizeObserver | undefined;
    if (Observer) {
      this.resizeObserver = new Observer(() => this.requestRender());
      this.resizeObserver.observe(stage);
    }
    void this.loadCanvases();
  }

  /** The tab loaded again: the list's papers and the Raw / Canvas links between papers. */
  public update(scope: HomePaper[], links: CanvasPair[]): void {
    this.scope = scope;
    this.links = links;
    // References may have been fetched or changed meanwhile; re-read them lazily.
    this.readGeneration += 1;
    this.bibliography.clear();
    this.referencesRead.clear();
    this.labels.clear();
    this.draw();
  }

  /** The drawer's paper is gone (deleted while on show). */
  public closePaper(): void {
    this.closeDrawer();
  }

  public destroy(): void {
    if (this.destroyed) { return; }
    this.closeMenu();
    this.closeDrawer();
    this.flush();
    this.destroyed = true;
    this.generation += 1;
    this.readGeneration += 1;
    if (this.frame !== undefined) { this.win.cancelAnimationFrame(this.frame); }
    this.frame = undefined;
    if (this.noticeTimer) { clearTimeout(this.noticeTimer); }
    this.resizeObserver?.disconnect();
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
    const id = preferred || this.current?.id || this.canvases[0]?.id;
    this.show(this.canvases.find((each) => each.id === id) || this.canvases[0]);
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
    this.bodyOf.clear();
    this.hidden.clear();
    this.ghostPoints.clear();
    this.layout = new ForceLayout();
    this.springSignature = "";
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
    this.flush();
    this.show(this.canvases.find((each) => each.id === id));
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

  /** Write a pending change now, with the nodes where the layout has them. */
  private flush(): void {
    if (this.saveTimer) { clearTimeout(this.saveTimer); }
    this.saveTimer = undefined;
    if (!this.current) { return; }
    if (this.layoutMoved) {
      this.syncPositions();
      this.dirty = true;
    }
    if (!this.dirty) { return; }
    this.dirty = false;
    void projectCanvasStore().save(this.current).catch((error) => this.failed(error));
  }

  private syncPositions(): void {
    this.layoutMoved = false;
    for (const body of this.bodies) {
      body.node.x = Math.round(body.x);
      body.node.y = Math.round(body.y);
    }
  }

  private onCanvas(): Set<string> {
    return new Set(this.byKey.keys());
  }

  // ------------------------------------------------------------------ editing

  /** Put `key` at `at` (canvas coordinates) with its linked papers around it. */
  private addPaper(key: string, at?: { x: number; y: number }): void {
    const current = this.current;
    const scope = scopeOf(splitKey(key).libraryID);
    if (!current || !scope || !this.host.paper(key)) { return; }
    const centre = at || this.stageCentre();
    const point = { x: Math.round(centre.x), y: Math.round(centre.y) };
    this.hidden.delete(key);
    let anchor = this.byKey.get(key);
    if (anchor) {
      // Already here: move it to the drop point.
      anchor.x = point.x;
      anchor.y = point.y;
    } else {
      if (current.nodes.length >= MAX_CANVAS_NODES) {
        this.notice(t("full", "A canvas holds at most { $count } papers", { count: MAX_CANVAS_NODES }));
        return;
      }
      current.nodes.push({ library: scope, itemKey: splitKey(key).itemKey, ...point });
    }
    const present = new Set([...this.byKey.keys(), key]);
    const partners = linkedPapers(key, this.links)
      .filter((each) => !present.has(each) && scopeOf(splitKey(each).libraryID) && this.host.paper(each))
      .slice(0, Math.max(0, MAX_CANVAS_NODES - current.nodes.length));
    const places = ringPlaces(point, partners.length, this.bodies);
    partners.slice(0, places.length).forEach((partner, index) => {
      this.hidden.delete(partner);
      current.nodes.push({ library: scopeOf(splitKey(partner).libraryID)!, itemKey: splitKey(partner).itemKey, ...places[index] });
    });
    this.selected = key;
    this.syncBodies();
    this.layout.reheat(0.6);
    this.changed();
    this.draw();
  }

  private removeNode(body: Body): void {
    const current = this.current;
    if (!current) { return; }
    current.nodes = current.nodes.filter((each) => each !== body.node);
    // Removed on purpose: do not offer it straight back as a ghost.
    if (body.key) { this.hidden.add(body.key); }
    if (body.key && this.selected === body.key) { this.selected = undefined; }
    if (body.key && this.drawerKey === body.key) { this.closeDrawer(); }
    if (body.key && this.hover === body.key) { this.hover = undefined; }
    this.syncBodies();
    this.layout.reheat(0.2);
    this.changed();
    this.draw();
  }

  /** Select a paper and show its page in the drawer; no key closes the drawer. */
  private select(key?: string): void {
    this.selected = key;
    this.edges = undefined;
    if (key && this.host.paper(key)) { this.openDrawer(key); } else { this.closeDrawer(); }
    this.requestRender();
    this.drawList();
    this.loadBibliography();
  }

  // ------------------------------------------------------------------ drawer

  private openDrawer(key: string): void {
    const { drawer, drawerBody } = this.ui;
    if (this.drawerKey === key && !drawer.hidden) { return; }
    this.drawerKey = key;
    drawer.hidden = false;
    this.element.classList.add("is-drawer-open");
    try {
      this.host.showPaper(key, drawerBody);
    } catch (error) {
      ztoolkit.log("[uniconnection] drawing the paper page failed", error);
    }
  }

  private closeDrawer(): void {
    if (this.drawerKey === undefined) { return; }
    this.drawerKey = undefined;
    this.ui.drawer.hidden = true;
    this.ui.drawerBody.replaceChildren();
    this.element.classList.remove("is-drawer-open");
    this.host.hidePaper();
  }

  // ------------------------------------------------------------------ layout

  /** Bodies for the document's nodes, keeping the ones already simulated. */
  private syncBodies(): void {
    const nodes = this.current?.nodes || [];
    const previous = this.bodyOf;
    this.bodyOf = new Map();
    this.byKey = new Map();
    this.bodies = nodes.map((node) => {
      const libraryID = libraryIDOf(node.library);
      const key = libraryID === undefined ? undefined : `${libraryID}:${node.itemKey}`;
      const body = previous.get(node) || { node, key, x: node.x, y: node.y, vx: 0, vy: 0 };
      body.key = key;
      this.bodyOf.set(node, body);
      if (key) { this.byKey.set(key, body); }
      return body;
    });
    this.layout.bodies = this.bodies;
    this.syncSprings();
    this.syncGhosts();
  }

  /** Ghosts from the Raw / Canvas links the tab loaded; suggestions only, never saved. */
  private syncGhosts(): void {
    const accept = (key: string) => Boolean(scopeOf(splitKey(key).libraryID) && this.host.paper(key));
    this.ghosts = this.current ? ghostPapers(this.onCanvas(), this.links, this.hidden, MAX_GHOSTS, accept) : [];
    const keys = new Set(this.ghosts.map((each) => each.key));
    for (const key of [...this.ghostPoints.keys()]) {
      if (!keys.has(key)) { this.ghostPoints.delete(key); }
    }
  }

  /** Springs from the relations between canvas papers; a change settles the layout again. */
  private syncSprings(): void {
    const index = new Map(this.bodies.map((body, position) => [body.key, position] as const));
    const pairs = layoutPairs({ ...this.relations(), selected: undefined });
    this.degree.clear();
    const springs = pairs.map((pair) => {
      this.degree.set(pair.from, (this.degree.get(pair.from) || 0) + 1);
      this.degree.set(pair.to, (this.degree.get(pair.to) || 0) + 1);
      return { source: index.get(pair.from)!, target: index.get(pair.to)!, strength: pair.strength };
    });
    this.layout.setSprings(springs);
    const signature = `${this.bodies.length}|${pairs.map((pair) => `${pair.from}>${pair.to}:${pair.strength}`).join(",")}`;
    if (this.springSignature && signature !== this.springSignature && this.reheatOnRead) {
      this.reheatOnRead = false;
      this.layout.reheat(0.4);
    }
    this.springSignature = signature;
    this.edges = undefined;
  }

  // ------------------------------------------------------------------ bibliography

  /** Read cached References for the canvas papers (and the selection); local only. */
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
    })).then(() => {
      if (this.destroyed || generation !== this.readGeneration) { return; }
      this.syncSprings();
      this.requestRender();
      this.drawList();
      this.drawFetch();
    });
  }

  /** Canvas papers without saved References: the explicit Fetch button's work. */
  private withoutReferences(): string[] {
    return [...this.onCanvas()].filter((key) => this.referencesRead.get(key) === false && this.host.paper(key));
  }

  private async fetchMissing(): Promise<void> {
    if (this.fetching) { return; }
    const keys = this.withoutReferences();
    if (!keys.length) { return; }
    const generation = this.generation;
    let failed = 0;
    try {
      for (const [index, key] of keys.entries()) {
        if (this.destroyed || generation !== this.generation) { return; }
        this.fetching = { done: index + 1, total: keys.length };
        this.drawFetch();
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
      // Re-read every canvas paper: a fetch can add citations in either direction.
      this.readGeneration += 1;
      this.referencesRead.clear();
      this.bibliography.clear();
    }
    if (this.destroyed || generation !== this.generation) { return; }
    if (failed) { this.notice(t("fetch-failed", "{ $count } papers' References could not be fetched", { count: failed })); }
    this.reheatOnRead = true;
    this.draw();
  }

  // ------------------------------------------------------------------ drawing

  private relations(): CanvasRelations {
    return { nodes: this.onCanvas(), links: this.links, bibliography: this.bibliography, selected: this.hover ?? this.selected };
  }

  private draw(): void {
    if (this.destroyed) { return; }
    this.syncBodies();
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
      empty.textContent = t("empty", "Drag papers here from the list. A paper brings the papers its Raw or Canvas links to, and those linking to it.");
    }
    this.requestRender();
    this.drawList();
    this.drawFetch();
    this.loadBibliography();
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
      this.step();
    });
  }

  private step(): void {
    if (this.destroyed) { return; }
    if (this.layout.tick()) {
      this.layoutMoved = true;
      this.render();
      this.requestRender();
      return;
    }
    if (this.layoutMoved && !this.bodies.some((body) => body.pinned)) {
      // Settled: keep where the nodes came to rest.
      this.syncPositions();
      this.changed();
    }
    this.render();
  }

  private render(): void {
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
    const fg = style.color || "#888";
    const accent = style.getPropertyValue("--accent-purple").trim() || ACCENT_FALLBACK;
    const font = `${LABEL_PX}px ${style.fontFamily || "sans-serif"}`;
    if (font !== this.labelFont) {
      this.labelFont = font;
      this.labels.clear();
    }

    const focus = this.hover ?? this.selected;
    const focused = focus && this.byKey.has(focus) ? focus : undefined;
    if (!this.edges || this.edges.focus !== focused) {
      this.edges = { focus: focused, edges: canvasEdges({ ...this.relations(), selected: focused }) };
    }
    const near = new Set<string>();
    if (focused) {
      near.add(focused);
      for (const edge of this.edges.edges) {
        if (edge.focus) { near.add(edge.from); near.add(edge.to); }
      }
    }
    const px = 1 / scale;
    // Labels fade out as the view zooms out, except around the focused paper.
    const fade = Math.min(1, Math.max(0, (scale - 0.4) / 0.25));

    // Ghosts underneath everything: they are not part of the canvas.
    ctx.font = font;
    this.renderGhosts(ctx, { fg, accent, px, focused, fade });

    // Edges: the quiet ones first, the focused paper's on top.
    ctx.lineCap = "round";
    for (const pass of [false, true]) {
      for (const edge of this.edges.edges) {
        if (edge.focus !== pass) { continue; }
        const from = this.byKey.get(edge.from), to = this.byKey.get(edge.to);
        if (!from || !to) { continue; }
        ctx.globalAlpha = pass ? 0.9 : focused ? 0.06 : 0.22;
        ctx.strokeStyle = pass ? accent : fg;
        ctx.fillStyle = ctx.strokeStyle;
        ctx.lineWidth = (pass ? 1.6 : 1) * px;
        ctx.setLineDash(edge.kind === "bibliography" ? [5 * px, 4 * px] : []);
        const start = this.rim(from, to, edge.mutual && pass ? 3 * px : 0);
        const end = this.rim(to, from, pass ? 3 * px : 0);
        ctx.beginPath();
        ctx.moveTo(start.x, start.y);
        ctx.lineTo(end.x, end.y);
        ctx.stroke();
        if (pass) {
          ctx.setLineDash([]);
          this.arrow(ctx, from, to, px);
          if (edge.mutual) { this.arrow(ctx, to, from, px); }
        }
      }
    }
    ctx.setLineDash([]);

    // Nodes.
    for (const body of this.bodies) {
      const key = body.key;
      const radius = this.radius(body);
      const dim = Boolean(focused) && !near.has(key || "");
      const paper = key ? this.host.paper(key) : undefined;
      ctx.globalAlpha = dim ? 0.2 : 1;
      ctx.beginPath();
      ctx.arc(body.x, body.y, radius, 0, Math.PI * 2);
      if (!paper) {
        ctx.strokeStyle = fg;
        ctx.globalAlpha *= 0.5;
        ctx.lineWidth = 1.2 * px;
        ctx.stroke();
        continue;
      }
      const emphasised = key === focused || key === this.selected;
      ctx.fillStyle = emphasised ? accent : fg;
      if (!emphasised) { ctx.globalAlpha *= near.has(key!) ? 0.85 : 0.55; }
      ctx.fill();
      if (key === this.selected) {
        ctx.globalAlpha = 0.45;
        ctx.strokeStyle = accent;
        ctx.lineWidth = 2 * px;
        ctx.beginPath();
        ctx.arc(body.x, body.y, radius + 4 * px, 0, Math.PI * 2);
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
      const alpha = related ? 1 : (focused ? 0.15 : 0.75) * fade;
      if (alpha < 0.02) { continue; }
      const lines = this.label(ctx, body);
      if (!lines.length) { continue; }
      // Around the focus, labels stay legible however far out the view is.
      const grow = related ? Math.max(1, 11 / (LABEL_PX * scale)) : 1;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = fg;
      ctx.translate(body.x, body.y + this.radius(body) + 4 * px);
      ctx.scale(grow, grow);
      if (related && key !== focused) { ctx.globalAlpha = 0.85; }
      lines.forEach((line, row) => ctx.fillText(line, 0, row * LABEL_PX * 1.2));
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }

  /**
   * Each ghost beside its first anchor, a dotted line to every anchor, a dashed ring
   * and a faint label. Emphasised while it or one of its anchors is focused; faded
   * further while another paper is.
   */
  private renderGhosts(
    ctx: CanvasRenderingContext2D,
    { fg, accent, px, focused, fade }: { fg: string; accent: string; px: number; focused?: string; fade: number },
  ): void {
    this.ghostPoints.clear();
    if (!this.ghosts.length) { return; }
    const middle = this.bodies.reduce((sum, body) => ({ x: sum.x + body.x / this.bodies.length, y: sum.y + body.y / this.bodies.length }), { x: 0, y: 0 });
    const byAnchor = new Map<string, GhostPaper[]>();
    for (const ghost of this.ghosts) {
      const anchor = ghost.anchors[0];
      if (!this.byKey.has(anchor)) { continue; }
      byAnchor.set(anchor, [...(byAnchor.get(anchor) || []), ghost]);
    }
    for (const [anchor, ghosts] of byAnchor) {
      const body = this.byKey.get(anchor)!;
      const away = this.bodies.length > 1 ? middle : { x: body.x, y: body.y + 1 };
      const distance = this.radius(body) + 80;
      ghostPlaces(body, away, ghosts.length, distance).forEach((point, index) => this.ghostPoints.set(ghosts[index].key, point));
    }
    const radius = nodeRadius(0);
    const lit = (ghost: GhostPaper) => ghost.key === this.hover || ghost.key === this.selected || (focused !== undefined && ghost.anchors.includes(focused));
    for (const pass of [false, true]) {
      for (const ghost of this.ghosts) {
        const point = this.ghostPoints.get(ghost.key);
        if (!point || lit(ghost) !== pass) { continue; }
        const base = pass ? 0.85 : focused ? 0.07 : 0.3;
        ctx.strokeStyle = pass ? accent : fg;
        ctx.lineWidth = px;
        ctx.globalAlpha = base * 0.7;
        ctx.setLineDash([2 * px, 3 * px]);
        for (const anchor of ghost.anchors) {
          const body = this.byKey.get(anchor);
          if (!body) { continue; }
          const dx = point.x - body.x, dy = point.y - body.y;
          const length = Math.hypot(dx, dy) || 1;
          const from = this.radius(body) + 2 * px, to = radius + 2 * px;
          if (length <= from + to) { continue; }
          ctx.beginPath();
          ctx.moveTo(body.x + (dx / length) * from, body.y + (dy / length) * from);
          ctx.lineTo(point.x - (dx / length) * to, point.y - (dy / length) * to);
          ctx.stroke();
        }
        ctx.globalAlpha = base;
        ctx.setLineDash([2.5 * px, 2 * px]);
        ctx.lineWidth = 1.3 * px;
        ctx.beginPath();
        ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        const alpha = pass ? 0.9 : (focused ? 0.08 : 0.45) * fade;
        if (alpha < 0.02) { continue; }
        const lines = this.ghostLabel(ctx, ghost.key);
        if (!lines.length) { continue; }
        const grow = pass ? Math.max(1, 11 / (LABEL_PX / px)) : 1;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = fg;
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.translate(point.x, point.y + radius + 4 * px);
        ctx.scale(grow, grow);
        lines.forEach((line, row) => ctx.fillText(line, 0, row * LABEL_PX * 1.2));
        ctx.restore();
      }
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  private ghostLabel(ctx: CanvasRenderingContext2D, key: string): string[] {
    const id = `ghost:${key}`;
    let lines = this.labels.get(id);
    if (!lines) {
      const paper = this.host.paper(key);
      lines = paper ? wrapLabel(ctx, `+ ${paper.title || paperCredit(paper) || "Untitled"}`, LABEL_WIDTH) : [];
      this.labels.set(id, lines);
    }
    return lines;
  }

  private radius(body: Body): number {
    return nodeRadius(body.key ? this.degree.get(body.key) || 0 : 0);
  }

  /** The point on `body`'s circle facing `toward`, `gap` further out. */
  private rim(body: Body, toward: Body, gap: number): { x: number; y: number } {
    const dx = toward.x - body.x, dy = toward.y - body.y;
    const distance = Math.hypot(dx, dy) || 1;
    const reach = this.radius(body) + gap;
    return { x: body.x + (dx / distance) * reach, y: body.y + (dy / distance) * reach };
  }

  /** An arrowhead at `to`'s rim, pointing from `from`. */
  private arrow(ctx: CanvasRenderingContext2D, from: Body, to: Body, px: number): void {
    const tip = this.rim(to, from, 2 * px);
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    const size = 7 * px;
    ctx.beginPath();
    ctx.moveTo(tip.x, tip.y);
    ctx.lineTo(tip.x - size * Math.cos(angle - 0.45), tip.y - size * Math.sin(angle - 0.45));
    ctx.lineTo(tip.x - size * Math.cos(angle + 0.45), tip.y - size * Math.sin(angle + 0.45));
    ctx.closePath();
    ctx.fill();
  }

  private label(ctx: CanvasRenderingContext2D, body: Body): string[] {
    const id = body.key || `${body.node.library}:${body.node.itemKey}`;
    let lines = this.labels.get(id);
    if (!lines) {
      const paper = body.key ? this.host.paper(body.key) : undefined;
      const text = paper ? paper.title || paperCredit(paper) || "Untitled" : t("missing", "Not in this library");
      lines = wrapLabel(ctx, text, LABEL_WIDTH);
      this.labels.set(id, lines);
    }
    return lines;
  }

  // ------------------------------------------------------------------ list

  private drawList(): void {
    if (this.destroyed) { return; }
    const { list } = this.ui;
    const scrollTop = list.scrollTop;
    list.replaceChildren();
    const present = this.onCanvas();
    const highlights = listHighlights({ ...this.relations(), selected: this.selected });
    const tokens = searchTokens(this.query);
    const matches = (paper: HomePaper) => {
      if (!tokens.length) { return true; }
      const text = `${paperCredit(paper)} ${paper.title} ${paper.authors.join(" ")} ${paper.year || ""}`.toLowerCase();
      return tokens.every((token) => text.includes(token));
    };
    // What the selection cites comes first, even from outside the list's scope.
    const cited: HomePaper[] = [];
    for (const key of highlights.keys()) {
      const paper = this.host.paper(key);
      if (paper && matches(paper)) { cited.push(paper); }
    }
    const citedKeys = new Set(cited.map((each) => `${each.libraryID}:${each.itemKey}`));
    const rest = sortCanvasList(
      this.scope.filter((paper) => !citedKeys.has(`${paper.libraryID}:${paper.itemKey}`) && matches(paper)),
      this.listSort,
      (paper) => ({
        key: `${paper.libraryID}:${paper.itemKey}`,
        credit: paperCredit(paper),
        title: paper.title,
        year: paper.year,
        dateAdded: paper.dateAdded,
        dateModified: paper.dateModified,
      }),
      this.links,
    );
    if (cited.length) {
      list.append(this.el("div", `${CLASS}__list-heading`, t("cited-heading", "Cited by the selection, not on the canvas · { $count }", { count: cited.length })));
      for (const paper of cited) { list.append(this.row(paper, present, highlights)); }
      if (rest.length) {
        list.append(this.el("div", `${CLASS}__list-heading`, t("all-heading", "Papers · { $count }", { count: rest.length })));
      }
    }
    for (const paper of rest.slice(0, this.listLimit)) { list.append(this.row(paper, present, highlights)); }
    if (rest.length > this.listLimit) {
      const more = this.el("div", `${CLASS}__more`, t("show-more", "Show { $count } more", { count: Math.min(LIST_PAGE, rest.length - this.listLimit) }));
      more.addEventListener("click", () => {
        this.listLimit += LIST_PAGE;
        this.drawList();
      });
      list.append(more);
    }
    if (!cited.length && !rest.length) {
      list.append(this.el("div", `${CLASS}__list-empty`, t("list-empty", "No paper matches.")));
    }
    list.scrollTop = scrollTop;
  }

  private row(paper: HomePaper, present: Set<string>, highlights: Map<string, CanvasEdgeKind>): HTMLElement {
    const key = `${paper.libraryID}:${paper.itemKey}`;
    const element = this.el("div", `${CLASS}__row`);
    element.draggable = Boolean(this.current);
    const kind = highlights.get(key);
    if (kind) { element.classList.add(`is-${kind}`); }
    element.classList.toggle("is-present", present.has(key));
    element.classList.toggle("is-selected", this.selected === key);
    const text = this.el("div", `${CLASS}__row-text`);
    text.append(this.el("strong", undefined, paperCredit(paper)), this.doc.createTextNode(` ${paper.title || "Untitled"}`));
    text.title = [paperCredit(paper), paper.title, paper.venue].filter(Boolean).join(" · ");
    const add = this.el("span", `${CLASS}__add`, present.has(key) ? "●" : "+");
    add.title = present.has(key)
      ? t("present-hint", "On the canvas")
      : t("add-hint", "Add to the canvas with its linked papers");
    element.append(text, add);

    element.addEventListener("dragstart", (event) => {
      event.dataTransfer?.setData(DRAG_TYPE, key);
      event.dataTransfer?.setData("text/plain", key);
      if (event.dataTransfer) { event.dataTransfer.effectAllowed = "copy"; }
    });
    add.addEventListener("click", (event) => {
      event.stopPropagation();
      if (present.has(key)) { this.focusNode(key); } else { this.addPaper(key); }
    });
    element.addEventListener("click", (event) => {
      if (event.ctrlKey || event.metaKey) {
        this.host.reveal(paper.itemID);
        return;
      }
      if (present.has(key)) { this.focusNode(key); } else { this.select(this.selected === key ? undefined : key); }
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
    this.menuState = { kind: "node", key: body.key, body };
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
    if (state.kind === "projects") { this.drawProjectMenu(state); } else { this.drawNodeMenu(state.body); }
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

  private drawNodeMenu(body: Body): void {
    const { menu } = this.ui;
    const key = body.key;
    const paper = key ? this.host.paper(key) : undefined;
    if (key && paper) {
      const head = this.el("div", `${CLASS}__menu-head`);
      const credit = paperCredit(paper);
      if (credit) { head.append(this.el("div", `${CLASS}__menu-credit`, credit)); }
      head.append(this.el("div", `${CLASS}__menu-title`, paper.title || "Untitled"));
      menu.append(head);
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
      menu.append(this.el("div", `${CLASS}__menu-head`, `${t("missing", "Not in this library")} · ${body.node.library} · ${body.node.itemKey}`));
    }
    const remove = this.menuItem(t("remove", "Remove from canvas"), () => this.removeNode(body));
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
      this.setHover(this.bodyAt(event.clientX, event.clientY)?.key ?? this.ghostAt(event.clientX, event.clientY));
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
        this.removeNode(body);
      } else if (event.key === "Escape") {
        if (this.menuState) { this.closeMenu(); } else { this.select(undefined); }
      }
    });
  }

  /** Press on the graph: drag a node, or pan; a press without moving is a click. */
  private press(event: PointerEvent): void {
    if (event.button !== 0 || !this.current) { return; }
    const { canvas, stage } = this.ui;
    stage.focus();
    this.closeMenu();
    const camera = this.current.camera;
    const body = this.bodyAt(event.clientX, event.clientY);
    const ghost = body ? undefined : this.ghostAt(event.clientX, event.clientY);
    const startX = event.clientX, startY = event.clientY, fromX = camera.x, fromY = camera.y;
    let moved = false;
    canvas.setPointerCapture(event.pointerId);
    const move = (each: PointerEvent) => {
      if (!moved && Math.hypot(each.clientX - startX, each.clientY - startY) < DRAG_SLOP) { return; }
      moved = true;
      if (body) {
        const point = this.toWorld(each.clientX, each.clientY);
        body.pinned = true;
        body.x = point.x;
        body.y = point.y;
        this.layout.reheat(0.25);
        this.layoutMoved = true;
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
      if (body) { body.pinned = false; }
      if (moved) {
        this.changed();
        this.requestRender();
        return;
      }
      if (ghost) {
        // A click on a ghost adds it where it was shown, as dropping it there would.
        const point = this.ghostPoints.get(ghost);
        this.setHover(undefined);
        this.addPaper(ghost, point);
        if (this.byKey.has(ghost)) { this.select(ghost); }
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
    const ghost = key && !this.byKey.has(key) ? this.ghosts.find((each) => each.key === key) : undefined;
    const lines = paper ? [paperCredit(paper), paper.title, paper.venue].filter(Boolean) : [];
    if (ghost) {
      const from = ghost.anchors.map((anchor) => {
        const each = this.host.paper(anchor);
        return each ? paperCredit(each) || each.title : "";
      }).filter(Boolean).join("; ");
      lines.push("", t("ghost-hint", "Linked with { $papers } through Raw / Canvas, not on the canvas. Click to add it.", { papers: from }));
    }
    this.ui.canvas.title = lines.join("\n");
    // Leaving a node keeps its passages unfolded, so the pointer can move on to the drawer.
    if (key && this.drawerKey !== undefined) { this.host.peekPaper(key); }
    this.requestRender();
  }

  /** The node under a screen point, topmost first. */
  private bodyAt(clientX: number, clientY: number): Body | undefined {
    if (!this.current) { return undefined; }
    const point = this.toWorld(clientX, clientY);
    const slack = 5 / this.current.camera.scale;
    for (let index = this.bodies.length - 1; index >= 0; index -= 1) {
      const body = this.bodies[index];
      if (Math.hypot(body.x - point.x, body.y - point.y) <= this.radius(body) + slack) { return body; }
    }
    return undefined;
  }

  /** The ghost under a screen point, if no node is. */
  private ghostAt(clientX: number, clientY: number): string | undefined {
    if (!this.current || !this.ghostPoints.size) { return undefined; }
    const point = this.toWorld(clientX, clientY);
    const reach = nodeRadius(0) + 5 / this.current.camera.scale;
    for (const [key, place] of this.ghostPoints) {
      if (Math.hypot(place.x - point.x, place.y - point.y) <= reach) { return key; }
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

  /** An empty canvas: the origin, where the layout gathers nodes, in the middle. */
  private centreCamera(): void {
    if (!this.current) { return; }
    const { stage } = this.ui;
    this.current.camera = { x: Math.round(stage.clientWidth / 2), y: Math.round(stage.clientHeight / 2), scale: 1 };
    this.requestRender();
  }

  private fit(): void {
    if (!this.current) { return; }
    const { stage } = this.ui;
    this.current.camera = fitCamera(this.bodies, stage.clientWidth, stage.clientHeight);
    this.requestRender();
    this.changed();
  }

  /** Select a node and bring it to the middle of the stage. */
  private focusNode(key: string): void {
    const body = this.byKey.get(key);
    if (!body || !this.current) { return; }
    const { stage } = this.ui;
    const camera = this.current.camera;
    camera.x = stage.clientWidth / 2 - body.x * camera.scale;
    camera.y = stage.clientHeight / 2 - body.y * camera.scale;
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

  /** A passing message over the graph; errors stay longer than confirmations. */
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

export const PROJECT_CANVAS_CSS = `
  .${CLASS} {
    position: relative;
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: minmax(220px, 300px) minmax(0, 1fr);
    gap: 10px;
  }
  .${CLASS}.is-drawer-open { grid-template-columns: minmax(220px, 300px) minmax(0, 1fr) minmax(300px, 36%); }
  .${CLASS}[hidden] { display: none; }
  .${CLASS}__drawer {
    position: relative;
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
  .${CLASS}__list-heading { margin: 6px 6px 2px; font-size: 0.85em; font-weight: 600; opacity: 0.75; }
  .${CLASS}__list-empty { margin: 8px; opacity: 0.7; }
  .${CLASS}__more { margin: 8px 6px; text-align: center; cursor: pointer; opacity: 0.75; }
  .${CLASS}__row {
    display: flex;
    gap: 6px;
    align-items: flex-start;
    padding: 4px 6px;
    border-left: 3px solid transparent;
    border-radius: 3px;
    cursor: grab;
  }
  .${CLASS}__row:hover { background: var(--fill-quinary, rgb(128 128 128 / 10%)); }
  .${CLASS}__row.is-selected { background: var(--fill-quarternary, rgb(128 128 128 / 22%)); }
  .${CLASS}__row.is-present .${CLASS}__row-text { opacity: 0.6; }
  .${CLASS}__row.is-link {
    border-left-color: var(--accent-purple, ${ACCENT_FALLBACK});
    background: color-mix(in srgb, var(--accent-purple, ${ACCENT_FALLBACK}) 16%, transparent);
  }
  .${CLASS}__row.is-bibliography {
    border-left: 3px dashed var(--accent-purple, ${ACCENT_FALLBACK});
    background: color-mix(in srgb, var(--accent-purple, ${ACCENT_FALLBACK}) 9%, transparent);
  }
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
  .${CLASS}__add { flex: none; width: 18px; text-align: center; border-radius: 3px; cursor: pointer; opacity: 0.7; }
  .${CLASS}__add:hover { opacity: 1; background: rgb(128 128 128 / 20%); }
  .${CLASS}__stage {
    position: relative;
    overflow: hidden;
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
  .${CLASS}__menu-opens { display: flex; flex-wrap: wrap; gap: 4px; padding: 0 4px 4px; }
  .${CLASS}__menu-button.is-open-target {
    padding: 1px 8px;
    border: 1px solid color-mix(in srgb, var(--accent-purple, ${ACCENT_FALLBACK}) 45%, transparent);
  }
`;
