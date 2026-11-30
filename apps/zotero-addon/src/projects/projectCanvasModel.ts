/**
 * Host-free model of a project canvas (docs/UNICONNECTION.md §4.3): the saved
 * document's shape and validation, which edges to draw for a focused paper, which
 * list rows to highlight, and the force layout that arranges the paper nodes.
 *
 * Papers are keyed by `ScopedItemKey` (`libraryID:itemKey`) in memory; the saved
 * document stores the portable library scope (`library` / `groups/<id>`) instead of
 * the local libraryID, which differs between devices.
 */

export const PROJECT_CANVAS_SCHEMA = 1 as const;
/** A document holding more nodes than this is refused rather than half-drawn. */
export const MAX_CANVAS_NODES = 2000;
/** Node radius, in canvas units, of a paper with no relation on the canvas. */
export const NODE_RADIUS = 5;
/** Rest length of a relation in the force layout. */
export const LINK_DISTANCE = 110;

export type CanvasLibraryScope = "library" | `groups/${number}`;

/** One paper on the canvas; `x`, `y` is the centre of its node. */
export interface CanvasNodeDocument {
  library: CanvasLibraryScope;
  itemKey: string;
  x: number;
  y: number;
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
  /** Drawn emphasised: it touches the focused paper. */
  focus: boolean;
}

export interface CanvasRelations {
  /** Papers on the canvas. */
  nodes: ReadonlySet<string>;
  /** Raw / Canvas links between papers. */
  links: readonly CanvasPair[];
  /** Citing paper → library papers in its cached References. */
  bibliography: ReadonlyMap<string, ReadonlySet<string>>;
  /** The paper hovered or selected, whose relations are drawn emphasised. */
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

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) { return 1; }
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

function finite(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * A saved document, or undefined when it is not one this build can read. Nodes that
 * are malformed are dropped; a paper placed twice keeps its first place.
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
    nodes.push({ library: each.library, itemKey: each.itemKey, x: finite(each.x), y: finite(each.y) });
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
function addEdges(
  out: Map<string, CanvasEdge>,
  pairs: Iterable<CanvasPair>,
  kind: CanvasEdgeKind,
  keep: (pair: CanvasPair) => boolean,
  focus: (pair: CanvasPair) => boolean,
): void {
  for (const pair of pairs) {
    if (pair.citing === pair.cited || !keep(pair)) { continue; }
    const key = pairKey(pair.citing, pair.cited);
    const known = out.get(key);
    if (!known) {
      out.set(key, { from: pair.citing, to: pair.cited, kind, mutual: false, focus: focus(pair) });
      continue;
    }
    // A Raw / Canvas link outranks the same pair found in a bibliography.
    if (known.kind !== kind) { continue; }
    if (known.from === pair.cited && known.to === pair.citing) { known.mutual = true; }
  }
}

function bibliographyPairs(bibliography: ReadonlyMap<string, ReadonlySet<string>>): CanvasPair[] {
  const pairs: CanvasPair[] = [];
  for (const [citing, cited] of bibliography) {
    for (const each of cited) { pairs.push({ citing, cited: each }); }
  }
  return pairs;
}

/**
 * The edges to draw between papers on the canvas.
 *
 * Every Raw / Canvas link between canvas papers is drawn. With a paper focused, the
 * edges touching it are emphasised, and its bibliography citations in either
 * direction that no link already covers are added (drawn dashed).
 */
export function canvasEdges(relations: CanvasRelations): CanvasEdge[] {
  const { nodes, selected } = relations;
  const onCanvas = (pair: CanvasPair) => nodes.has(pair.citing) && nodes.has(pair.cited);
  const focused = selected && nodes.has(selected) ? selected : undefined;
  const touches = (pair: CanvasPair) => pair.citing === focused || pair.cited === focused;
  const edges = new Map<string, CanvasEdge>();
  addEdges(edges, relations.links, "link", onCanvas, touches);
  if (focused) {
    addEdges(edges, bibliographyPairs(relations.bibliography), "bibliography", (pair) => onCanvas(pair) && touches(pair), () => true);
  }
  return [...edges.values()];
}

/** A spring of the force layout between two canvas papers. */
export interface LayoutPair {
  from: string;
  to: string;
  /** 1 for a Raw / Canvas link; weaker for a citation only in cached References. */
  strength: number;
}

const BIBLIOGRAPHY_PULL = 0.35;

/** Every relation between canvas papers, once per pair, as the layout's springs. */
export function layoutPairs(relations: CanvasRelations): LayoutPair[] {
  const edges = new Map<string, CanvasEdge>();
  const onCanvas = (pair: CanvasPair) => relations.nodes.has(pair.citing) && relations.nodes.has(pair.cited);
  addEdges(edges, relations.links, "link", onCanvas, () => false);
  addEdges(edges, bibliographyPairs(relations.bibliography), "bibliography", onCanvas, () => false);
  return [...edges.values()]
    .map((edge) => ({ from: edge.from, to: edge.to, strength: edge.kind === "link" ? 1 : BIBLIOGRAPHY_PULL }))
    .sort((left, right) => left.from.localeCompare(right.from) || left.to.localeCompare(right.to));
}

/** Larger for a paper with more relations on the canvas, as in a graph view. */
export function nodeRadius(degree: number): number {
  return Math.min(14, NODE_RADIUS + Math.sqrt(Math.max(0, degree)) * 2);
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

/**
 * List rows to highlight for the selected paper: the papers it cites that are not
 * on the canvas yet — `link` when its Raw or Canvas links them, else `bibliography`.
 */
export function listHighlights(relations: CanvasRelations): Map<string, CanvasEdgeKind> {
  const { selected, nodes } = relations;
  const out = new Map<string, CanvasEdgeKind>();
  if (!selected) { return out; }
  for (const pair of relations.links) {
    if (pair.citing === selected && pair.cited !== selected && !nodes.has(pair.cited)) { out.set(pair.cited, "link"); }
  }
  for (const cited of relations.bibliography.get(selected) || []) {
    if (cited !== selected && !nodes.has(cited) && !out.has(cited)) { out.set(cited, "bibliography"); }
  }
  return out;
}

/** Papers linked to `key` from its own Raw / Canvas, or linking to it from theirs. */
export function linkedPapers(key: string, links: readonly CanvasPair[]): string[] {
  const out = new Set<string>();
  for (const pair of links) {
    if (pair.citing === key && pair.cited !== key) { out.add(pair.cited); }
    if (pair.cited === key && pair.citing !== key) { out.add(pair.citing); }
  }
  return [...out].sort();
}

/** A paper off the canvas that a canvas paper's Raw / Canvas links (either way): drawn as a ghost. */
export interface GhostPaper {
  key: string;
  /** The canvas papers it is linked with, sorted; the ghost sits beside the first. */
  anchors: string[];
}

/**
 * Ghosts for the Raw / Canvas link partners of canvas papers that are not on the
 * canvas themselves, leaving out `hidden` (removed from the canvas this session) and
 * whatever `accept` refuses. Sorted by key; at most `limit`. Ghosts are a suggestion
 * only: nothing about them is saved.
 */
export function ghostPapers(
  nodes: ReadonlySet<string>,
  links: readonly CanvasPair[],
  hidden: ReadonlySet<string>,
  limit: number,
  accept: (key: string) => boolean = () => true,
): GhostPaper[] {
  const anchors = new Map<string, Set<string>>();
  const note = (ghost: string, anchor: string) => {
    if (ghost === anchor || nodes.has(ghost) || hidden.has(ghost)) { return; }
    let set = anchors.get(ghost);
    if (!set) { anchors.set(ghost, set = new Set()); }
    set.add(anchor);
  };
  for (const pair of links) {
    if (nodes.has(pair.citing)) { note(pair.cited, pair.citing); }
    if (nodes.has(pair.cited)) { note(pair.citing, pair.cited); }
  }
  const out: GhostPaper[] = [];
  for (const key of [...anchors.keys()].sort()) {
    if (out.length >= Math.max(0, limit)) { break; }
    if (!accept(key)) { continue; }
    out.push({ key, anchors: [...anchors.get(key)!].sort() });
  }
  return out;
}

interface Point { x: number; y: number }

/**
 * Places for `count` ghosts beside `anchor`, fanned out on the side facing away from
 * `away` (usually the middle of the canvas), further rows outward when crowded.
 */
export function ghostPlaces(anchor: Point, away: Point, count: number, distance = LINK_DISTANCE * 0.8): Point[] {
  const dx = anchor.x - away.x, dy = anchor.y - away.y;
  const base = Math.hypot(dx, dy) > 1 ? Math.atan2(dy, dx) : -Math.PI / 2;
  const perRow = 5;
  const step = 0.5;
  const out: Point[] = [];
  for (let index = 0; index < count; index += 1) {
    const row = Math.floor(index / perRow);
    const inRow = Math.min(perRow, count - row * perRow);
    const slot = index % perRow;
    const angle = base + (slot - (inRow - 1) / 2) * step;
    const radius = distance * (1 + row * 0.55);
    out.push({ x: anchor.x + Math.cos(angle) * radius, y: anchor.y + Math.sin(angle) * radius });
  }
  return out;
}

/**
 * Free places for `count` papers around `center`, on rings growing outward, at least
 * `spacing` from every node already placed. Deterministic, so the same drop lays out
 * the same way; the force layout settles them afterwards.
 */
export function ringPlaces(center: Point, count: number, taken: readonly Point[], spacing = LINK_DISTANCE * 0.6): Point[] {
  const placed: Point[] = [];
  const all = [...taken];
  const free = (point: Point) => all.every((each) => Math.hypot(each.x - point.x, each.y - point.y) >= spacing);
  for (let ring = 1; placed.length < count && ring < 60; ring += 1) {
    const radius = ring * spacing * 1.2;
    const slots = Math.max(6, Math.floor((2 * Math.PI * radius) / spacing));
    for (let slot = 0; slot < slots && placed.length < count; slot += 1) {
      const angle = (2 * Math.PI * slot) / slots - Math.PI / 2 + ring * 0.37;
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

// ------------------------------------------------------------------ force layout

export interface LayoutBody {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Held in place (being dragged). */
  pinned?: boolean;
}

export interface LayoutSpring {
  source: number;
  target: number;
  strength: number;
}

export const LAYOUT_FORCES = {
  repel: 1400,
  /** Bodies farther apart than this do not push each other (keeps a tick near-linear). */
  repelRange: 480,
  center: 0.012,
  springDistance: LINK_DISTANCE,
  /** Share of velocity kept from one tick to the next. */
  velocityKeep: 0.55,
  alphaDecay: 0.03,
  alphaMin: 0.004,
};

/**
 * A small force simulation in the manner of d3-force, as Obsidian's graph view uses:
 * bodies repel, springs pull related papers to a rest length, and a weak pull keeps
 * the whole near the origin. `alpha` cools every tick; at `alphaMin` it stops.
 */
export class ForceLayout {
  public alpha = 0;
  private degree: number[] = [];

  public constructor(public bodies: LayoutBody[] = [], public springs: LayoutSpring[] = []) {
    this.setSprings(springs);
  }

  public setSprings(springs: LayoutSpring[]): void {
    this.springs = springs.filter((each) => each.source !== each.target && this.bodies[each.source] && this.bodies[each.target]);
    this.degree = this.bodies.map(() => 0);
    for (const spring of this.springs) {
      this.degree[spring.source] += 1;
      this.degree[spring.target] += 1;
    }
  }

  public get running(): boolean {
    return this.alpha >= LAYOUT_FORCES.alphaMin;
  }

  public reheat(alpha: number): void {
    this.alpha = Math.min(1, Math.max(this.alpha, alpha));
  }

  /** One step; false once the layout has cooled. */
  public tick(): boolean {
    if (!this.running) { return false; }
    const { bodies } = this;
    const alpha = this.alpha;
    const forces = LAYOUT_FORCES;
    this.repel(alpha);
    for (const spring of this.springs) {
      const source = bodies[spring.source], target = bodies[spring.target];
      let dx = target.x + target.vx - source.x - source.vx;
      let dy = target.y + target.vy - source.y - source.vy;
      let distance = Math.hypot(dx, dy);
      if (!distance) { dx = 0.01; dy = 0.01; distance = Math.hypot(dx, dy); }
      // Spread the pull over a hub's springs, so a well-cited paper is not yanked about.
      const share = spring.strength / Math.max(1, Math.min(this.degree[spring.source], this.degree[spring.target]));
      const pull = ((distance - forces.springDistance) / distance) * alpha * share;
      const sourceShare = this.degree[spring.target] / Math.max(1, this.degree[spring.source] + this.degree[spring.target]);
      target.vx -= dx * pull * (1 - sourceShare);
      target.vy -= dy * pull * (1 - sourceShare);
      source.vx += dx * pull * sourceShare;
      source.vy += dy * pull * sourceShare;
    }
    for (const body of bodies) {
      if (body.pinned) {
        body.vx = 0;
        body.vy = 0;
        continue;
      }
      body.vx -= body.x * forces.center * alpha;
      body.vy -= body.y * forces.center * alpha;
      body.vx *= forces.velocityKeep;
      body.vy *= forces.velocityKeep;
      body.x += body.vx;
      body.y += body.vy;
    }
    this.alpha *= 1 - forces.alphaDecay;
    return true;
  }

  /** Pairwise repulsion within `repelRange`, bucketed on a grid of that size. */
  private repel(alpha: number): void {
    const { bodies } = this;
    const range = LAYOUT_FORCES.repelRange;
    const buckets = new Map<string, number[]>();
    bodies.forEach((body, index) => {
      const key = `${Math.floor(body.x / range)}:${Math.floor(body.y / range)}`;
      const bucket = buckets.get(key);
      if (bucket) { bucket.push(index); } else { buckets.set(key, [index]); }
    });
    for (let i = 0; i < bodies.length; i += 1) {
      const body = bodies[i];
      const cx = Math.floor(body.x / range), cy = Math.floor(body.y / range);
      for (let ox = -1; ox <= 1; ox += 1) {
        for (let oy = -1; oy <= 1; oy += 1) {
          for (const j of buckets.get(`${cx + ox}:${cy + oy}`) || []) {
            if (j <= i) { continue; }
            const other = bodies[j];
            let dx = other.x - body.x, dy = other.y - body.y;
            let squared = dx * dx + dy * dy;
            if (squared >= range * range) { continue; }
            if (squared < 1) {
              // Coincident bodies: a fixed nudge picks a direction to part along.
              dx = (j - i) % 2 ? 1 : -1;
              dy = 1;
              squared = 2;
            }
            const push = (LAYOUT_FORCES.repel * alpha) / squared;
            body.vx -= dx * push;
            body.vy -= dy * push;
            other.vx += dx * push;
            other.vy += dy * push;
          }
        }
      }
    }
  }
}
