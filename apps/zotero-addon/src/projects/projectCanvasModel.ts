/**
 * Host-free model of a project canvas (docs/UNICONNECTION.md §4.3): the saved
 * document's shape and validation, the edges to draw for the focused paper, the
 * papers related to it (the list's Related tab), free places for new nodes, and the
 * drawer's width bounds.
 *
 * The canvas is a board the user arranges: nodes stay where the user puts them, and
 * nothing is laid out or added automatically.
 *
 * Papers are keyed by `ScopedItemKey` (`libraryID:itemKey`) in memory; the saved
 * document stores the portable library scope (`library` / `groups/<id>`) instead of
 * the local libraryID, which differs between devices.
 */

export const PROJECT_CANVAS_SCHEMA = 1 as const;
/** A document holding more nodes than this is refused rather than half-drawn. */
export const MAX_CANVAS_NODES = 2000;
/** Node radius, in canvas units. */
export const NODE_RADIUS = 7;
/** How far apart, in canvas units, papers placed by the add button are kept from other nodes. */
export const PLACE_SPACING = 90;

export type CanvasLibraryScope = "library" | `groups/${number}`;

/**
 * A node's colour: an index into the canvas's palette, the user's own mark (read,
 * important…) for this canvas only. No colour: not marked, drawn hollow.
 */
export type CanvasColor = 1 | 2 | 3 | 4 | 5;

export const CANVAS_COLORS: readonly CanvasColor[] = [1, 2, 3, 4, 5];

/** One paper on the canvas; `x`, `y` is the centre of its node. */
export interface CanvasNodeDocument {
  library: CanvasLibraryScope;
  itemKey: string;
  x: number;
  y: number;
  /** Optional: absent in files written before colours existed, and on unmarked nodes. */
  color?: CanvasColor;
}

export interface CanvasCamera {
  x: number;
  y: number;
  scale: number;
}

export interface ProjectCanvasDocument {
  schema: typeof PROJECT_CANVAS_SCHEMA;
  id: string;
  name: string;
  nodes: CanvasNodeDocument[];
  camera: CanvasCamera;
  createdAt: number;
  updatedAt: number;
}

/** One paper-to-paper relation: `citing` mentions or cites `cited`. */
export interface CanvasPair {
  citing: string;
  cited: string;
}

/**
 * `link`: written with `@` in the citing paper's Raw or Canvas (drawn solid).
 * `bibliography`: in the citing paper's cached provider References (drawn dashed).
 */
export type CanvasEdgeKind = "link" | "bibliography";

export interface CanvasEdge {
  /** The citing end; with `mutual`, both ends cite each other. */
  from: string;
  to: string;
  kind: CanvasEdgeKind;
  mutual: boolean;
}

export interface CanvasRelations {
  /** Papers on the canvas. */
  nodes: ReadonlySet<string>;
  /** Raw / Canvas links between papers. */
  links: readonly CanvasPair[];
  /** Citing paper → library papers in its cached References. */
  bibliography: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * Cited paper → library papers whose cached References (or excerpt notes) cite it;
   * read for the selected paper only.
   */
  citedBy: ReadonlyMap<string, ReadonlySet<string>>;
  /** The paper hovered or selected, whose relations are drawn. */
  selected?: string;
}

const OBJECT_ID = /^canvas_[A-Za-z0-9]{8,64}$/;
const ITEM_KEY = /^[A-Za-z0-9]{1,32}$/;
const GROUP_SCOPE = /^groups\/[1-9][0-9]{0,15}$/;
const MIN_SCALE = 0.1;
const MAX_SCALE = 4;

export function isCanvasID(value: unknown): value is string {
  return typeof value === "string" && OBJECT_ID.test(value);
}

export function isLibraryScope(value: unknown): value is CanvasLibraryScope {
  return value === "library" || (typeof value === "string" && GROUP_SCOPE.test(value));
}

export function isCanvasColor(value: unknown): value is CanvasColor {
  return CANVAS_COLORS.includes(value as CanvasColor);
}

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) { return 1; }
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

function finite(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * A saved document, or undefined when it is not one this build can read. Nodes that
 * are malformed are dropped; a paper placed twice keeps its first place. A colour
 * outside the palette reads as none.
 */
export function parseCanvasDocument(value: unknown): ProjectCanvasDocument | undefined {
  const raw = value as Partial<ProjectCanvasDocument> | null;
  if (!raw || typeof raw !== "object" || raw.schema !== PROJECT_CANVAS_SCHEMA || !isCanvasID(raw.id)) {
    return undefined;
  }
  if (!Array.isArray(raw.nodes) || raw.nodes.length > MAX_CANVAS_NODES) { return undefined; }
  const seen = new Set<string>();
  const nodes: CanvasNodeDocument[] = [];
  for (const node of raw.nodes as unknown[]) {
    const each = node as Partial<CanvasNodeDocument> | null;
    if (!each || !isLibraryScope(each.library) || typeof each.itemKey !== "string" || !ITEM_KEY.test(each.itemKey)) {
      continue;
    }
    const key = `${each.library}:${each.itemKey}`;
    if (seen.has(key)) { continue; }
    seen.add(key);
    nodes.push({
      library: each.library,
      itemKey: each.itemKey,
      x: finite(each.x),
      y: finite(each.y),
      ...(isCanvasColor(each.color) ? { color: each.color } : {}),
    });
  }
  const camera = (raw.camera || {}) as Partial<CanvasCamera>;
  return {
    schema: PROJECT_CANVAS_SCHEMA,
    id: raw.id,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 200) : "Untitled",
    nodes,
    camera: { x: finite(camera.x), y: finite(camera.y), scale: clampScale(finite(camera.scale, 1)) },
    createdAt: finite(raw.createdAt),
    updatedAt: finite(raw.updatedAt),
  };
}

export function emptyCanvasDocument(id: string, name: string, now: number): ProjectCanvasDocument {
  return {
    schema: PROJECT_CANVAS_SCHEMA,
    id,
    name: name.trim().slice(0, 200) || "Untitled",
    nodes: [],
    camera: { x: 0, y: 0, scale: 1 },
    createdAt: now,
    updatedAt: now,
  };
}

function pairKey(left: string, right: string): string {
  return left < right ? `${left}\n${right}` : `${right}\n${left}`;
}

/** Directed relations of one kind, folded into one edge per pair of papers. */
function addEdges(out: Map<string, CanvasEdge>, pairs: Iterable<CanvasPair>, kind: CanvasEdgeKind, keep: (pair: CanvasPair) => boolean): void {
  for (const pair of pairs) {
    if (pair.citing === pair.cited || !keep(pair)) { continue; }
    const key = pairKey(pair.citing, pair.cited);
    const known = out.get(key);
    if (!known) {
      out.set(key, { from: pair.citing, to: pair.cited, kind, mutual: false });
      continue;
    }
    // A Raw / Canvas link outranks the same pair found in a bibliography.
    if (known.kind !== kind) { continue; }
    if (known.from === pair.cited && known.to === pair.citing) { known.mutual = true; }
  }
}

/** Citations from cached References, in both stores, as citing → cited pairs. */
function bibliographyPairs(relations: Pick<CanvasRelations, "bibliography" | "citedBy">): CanvasPair[] {
  const pairs: CanvasPair[] = [];
  for (const [citing, cited] of relations.bibliography) {
    for (const each of cited) { pairs.push({ citing, cited: each }); }
  }
  for (const [cited, citing] of relations.citedBy) {
    for (const each of citing) { pairs.push({ citing: each, cited }); }
  }
  return pairs;
}

/**
 * The edges to draw: only the focused paper's, to the other papers on the canvas —
 * solid for its Raw / Canvas links, dashed for citations in cached References that no
 * link already covers, each pointing from the citing paper to the cited one. Nothing
 * focused (or a focus off the canvas): no edge at all.
 */
export function canvasEdges(relations: CanvasRelations): CanvasEdge[] {
  const { nodes, selected } = relations;
  if (!selected || !nodes.has(selected)) { return []; }
  const keep = (pair: CanvasPair) => nodes.has(pair.citing) && nodes.has(pair.cited)
    && (pair.citing === selected || pair.cited === selected);
  const edges = new Map<string, CanvasEdge>();
  addEdges(edges, relations.links, "link", keep);
  addEdges(edges, bibliographyPairs(relations), "bibliography", keep);
  return [...edges.values()];
}

/**
 * How a paper relates to the focused one: `link-out` the focus's Raw / Canvas links
 * it (`@→`), `link-in` its own Raw / Canvas links the focus (`@←`), `cites` it is in
 * the focus's cached References (`→`), `cited-by` the focus is in its cached
 * References (`←`).
 */
export type RelationMark = "link-out" | "link-in" | "cites" | "cited-by";

const MARK_ORDER: readonly RelationMark[] = ["link-out", "link-in", "cites", "cited-by"];

/** The Related tab's groups, in order: `@` links, References, Cited by. */
export type RelatedGroup = "link" | "references" | "citedBy";

export const RELATED_GROUPS: readonly RelatedGroup[] = ["link", "references", "citedBy"];

/** Every paper related to `focus` (never itself), with its marks in a fixed order. */
export function relatedMarks(focus: string, relations: Omit<CanvasRelations, "nodes" | "selected">): Map<string, RelationMark[]> {
  const found = new Map<string, Set<RelationMark>>();
  const mark = (key: string, each: RelationMark) => {
    if (key === focus) { return; }
    let set = found.get(key);
    if (!set) { found.set(key, set = new Set()); }
    set.add(each);
  };
  for (const pair of relations.links) {
    if (pair.citing === focus) { mark(pair.cited, "link-out"); }
    if (pair.cited === focus) { mark(pair.citing, "link-in"); }
  }
  for (const cited of relations.bibliography.get(focus) || []) { mark(cited, "cites"); }
  for (const [citing, cited] of relations.bibliography) {
    if (cited.has(focus)) { mark(citing, "cited-by"); }
  }
  for (const citing of relations.citedBy.get(focus) || []) { mark(citing, "cited-by"); }
  return new Map([...found].map(([key, set]) => [key, MARK_ORDER.filter((each) => set.has(each))]));
}

/** The one group a related paper is listed in: a link first, then References, then Cited by. */
export function relatedGroup(marks: readonly RelationMark[]): RelatedGroup {
  if (marks.includes("link-out") || marks.includes("link-in")) { return "link"; }
  return marks.includes("cites") ? "references" : "citedBy";
}

/** The short label a list row shows for a mark. */
export function markLabel(mark: RelationMark): string {
  return { "link-out": "@→", "link-in": "@←", cites: "→", "cited-by": "←" }[mark];
}

export interface RelatedList {
  /** Related papers not on the canvas, by group, each once; keys in `marks` order. */
  groups: Record<RelatedGroup, string[]>;
  /** Related papers already on the canvas. */
  present: number;
}

/** The Related tab: papers off the canvas by group, and how many related papers are on it. */
export function relatedList(marks: ReadonlyMap<string, readonly RelationMark[]>, nodes: ReadonlySet<string>): RelatedList {
  const groups: Record<RelatedGroup, string[]> = { link: [], references: [], citedBy: [] };
  let present = 0;
  for (const [key, each] of marks) {
    if (nodes.has(key)) {
      present += 1;
      continue;
    }
    groups[relatedGroup(each)].push(key);
  }
  return { groups, present };
}

/** Orders of the canvas's paper list. */
export type CanvasListSort = "author" | "title" | "year" | "added" | "modified" | "linked";

export const CANVAS_LIST_SORTS: readonly CanvasListSort[] = ["author", "title", "year", "added", "modified", "linked"];

/** What the paper list sorts a paper by. */
export interface CanvasListEntry {
  key: string;
  /** `Smith et al. (2014)`; empty when the paper has neither authors nor year. */
  credit: string;
  title: string;
  year?: string;
  /** Epoch ms the item was added to Zotero. */
  dateAdded?: number;
  /** Epoch ms the item itself last changed in Zotero. */
  dateModified?: number;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Text order with empty values last, so papers missing the field do not lead the list. */
function byText(left: string, right: string): number {
  if (!left || !right) { return Number(!left) - Number(!right); }
  return collator.compare(left, right);
}

/** Descending number order with missing values last. */
function byNewer(left: number | undefined, right: number | undefined): number {
  if (left === undefined || right === undefined) { return Number(left === undefined) - Number(right === undefined); }
  return right - left;
}

/** Papers each paper is linked with through Raw / Canvas, either direction. */
export function linkCounts(links: Iterable<CanvasPair>): Map<string, number> {
  const partners = new Map<string, Set<string>>();
  const add = (from: string, to: string) => {
    let set = partners.get(from);
    if (!set) { partners.set(from, set = new Set()); }
    set.add(to);
  };
  for (const { citing, cited } of links) {
    if (citing === cited) { continue; }
    add(citing, cited);
    add(cited, citing);
  }
  return new Map([...partners].map(([key, set]) => [key, set.size]));
}

/**
 * The paper list in `sort` order: `author` and `title` A–Z, `year`, `added` and
 * `modified` newest first, `linked` by Raw / Canvas partners. Papers missing the sort field go
 * last; ties fall back to author, then title, then key.
 */
export function sortCanvasList<T>(
  papers: readonly T[],
  sort: CanvasListSort,
  entry: (paper: T) => CanvasListEntry,
  links: Iterable<CanvasPair> = [],
): T[] {
  const counts = sort === "linked" ? linkCounts(links) : undefined;
  const byAuthor = (left: CanvasListEntry, right: CanvasListEntry) => byText(left.credit, right.credit)
    || byText(left.title, right.title) || left.key.localeCompare(right.key);
  const order: Record<CanvasListSort, (left: CanvasListEntry, right: CanvasListEntry) => number> = {
    author: byAuthor,
    title: (left, right) => byText(left.title, right.title) || byAuthor(left, right),
    year: (left, right) => byNewer(yearNumber(left.year), yearNumber(right.year)) || byAuthor(left, right),
    added: (left, right) => byNewer(left.dateAdded, right.dateAdded) || byAuthor(left, right),
    modified: (left, right) => byNewer(left.dateModified, right.dateModified) || byAuthor(left, right),
    linked: (left, right) => (counts!.get(right.key) || 0) - (counts!.get(left.key) || 0) || byAuthor(left, right),
  };
  const compare = order[sort] || byAuthor;
  return papers
    .map((paper) => ({ paper, entry: entry(paper) }))
    .sort((left, right) => compare(left.entry, right.entry))
    .map((each) => each.paper);
}

function yearNumber(year?: string): number | undefined {
  const match = year?.match(/\d{3,4}/);
  return match ? Number(match[0]) : undefined;
}

interface Point { x: number; y: number }

/**
 * A free place for a paper near `center`: the centre itself when no node is within
 * `spacing` of it, else the first free spot on rings growing outward. Deterministic,
 * so the same click lands the same way.
 */
export function freePlace(center: Point, taken: readonly Point[], spacing = PLACE_SPACING): Point {
  const free = (point: Point) => taken.every((each) => Math.hypot(each.x - point.x, each.y - point.y) >= spacing);
  const middle = { x: Math.round(center.x), y: Math.round(center.y) };
  if (free(middle)) { return middle; }
  return ringPlaces(center, 1, taken, spacing)[0] || { x: middle.x + spacing, y: middle.y };
}

/**
 * Free places for `count` papers around `center`, on rings growing outward, at least
 * `spacing` from every node already placed and from each other.
 */
export function ringPlaces(center: Point, count: number, taken: readonly Point[], spacing = PLACE_SPACING): Point[] {
  const placed: Point[] = [];
  const all = [...taken];
  const free = (point: Point) => all.every((each) => Math.hypot(each.x - point.x, each.y - point.y) >= spacing);
  for (let ring = 1; placed.length < count && ring < 60; ring += 1) {
    const radius = ring * spacing * 1.2;
    const slots = Math.max(6, Math.floor((2 * Math.PI * radius) / spacing));
    for (let slot = 0; slot < slots && placed.length < count; slot += 1) {
      // Start to the right of the centre, where a label has the most room.
      const angle = (2 * Math.PI * slot) / slots + ring * 0.37;
      const point = { x: Math.round(center.x + Math.cos(angle) * radius), y: Math.round(center.y + Math.sin(angle) * radius) };
      if (!free(point)) { continue; }
      placed.push(point);
      all.push(point);
    }
  }
  return placed;
}

/** The camera showing every node centre with `margin` around it (room for labels). */
export function fitCamera(nodes: readonly Point[], width: number, height: number, margin = 80): CanvasCamera {
  if (!nodes.length || width <= 0 || height <= 0) { return { x: Math.round(width / 2) || 0, y: Math.round(height / 2) || 0, scale: 1 }; }
  const left = Math.min(...nodes.map((each) => each.x)) - margin;
  const top = Math.min(...nodes.map((each) => each.y)) - margin;
  const right = Math.max(...nodes.map((each) => each.x)) + margin;
  const bottom = Math.max(...nodes.map((each) => each.y)) + margin;
  const scale = clampScale(Math.min(1.6, width / (right - left), height / (bottom - top)));
  return {
    scale,
    x: Math.round((width - (right - left) * scale) / 2 - left * scale),
    y: Math.round((height - (bottom - top) * scale) / 2 - top * scale),
  };
}

// ------------------------------------------------------------------ drawer

export const DRAWER_DEFAULT_WIDTH = 420;
export const DRAWER_MIN_WIDTH = 280;
export const DRAWER_MAX_WIDTH = 960;
/** The canvas between the list and the drawer keeps at least this much width. */
export const STAGE_MIN_WIDTH = 240;

/**
 * The drawer's width within its bounds: at least DRAWER_MIN_WIDTH, at most
 * DRAWER_MAX_WIDTH and what leaves the canvas STAGE_MIN_WIDTH of `room` (the width
 * the canvas and the drawer share). A value that is not a number is the default.
 */
export function clampDrawerWidth(width: unknown, room = Infinity): number {
  const value = typeof width === "number" && Number.isFinite(width) ? Math.round(width) : DRAWER_DEFAULT_WIDTH;
  const most = Math.min(DRAWER_MAX_WIDTH, Number.isFinite(room) ? room - STAGE_MIN_WIDTH : DRAWER_MAX_WIDTH);
  return Math.max(DRAWER_MIN_WIDTH, Math.min(value, most));
}
