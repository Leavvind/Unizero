/**
 * Canvas Cards for capture: where "Add to the map" puts a new Card, and how
 * selected Cards merge. The layout and merge rules are pure functions over
 * Obsidian's documented Canvas data; the runtime slice they are applied through
 * is undocumented, so every runtime member is optional and checked before use.
 */

import type { AllCanvasNodeData, CanvasData, CanvasEdgeData, CanvasTextData } from "obsidian/canvas";
import type { ItemView } from "obsidian";

export const CARD_WIDTH = 360;
export const CARD_GAP = 20;

const MIN_CARD_HEIGHT = 60;
const MAX_CARD_HEIGHT = 600;
const LINE_HEIGHT = 26;
const VERTICAL_PADDING = 30;
const HORIZONTAL_PADDING = 48;
/** Width of one Latin character; CJK and other wide characters count twice. */
const CHARACTER_WIDTH = 7.5;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export type Anchor =
  | { kind: "center"; x: number; y: number }
  | { kind: "below"; rect: Rect };

// --- Pure layout and merge rules ---------------------------------------------

/** A height that fits `text` wrapped in a Card of `width`, within sane bounds. */
export function estimateCardHeight(text: string, width: number = CARD_WIDTH, maxHeight: number = MAX_CARD_HEIGHT): number {
  const unitsPerLine = Math.max(10, Math.floor((width - HORIZONTAL_PADDING) / CHARACTER_WIDTH));
  let lines = 0;
  for (const line of text.split("\n")) {
    lines += Math.max(1, Math.ceil(displayUnits(line) / unitsPerLine));
  }
  const height = lines * LINE_HEIGHT + VERTICAL_PADDING;
  return Math.min(maxHeight, Math.max(MIN_CARD_HEIGHT, height));
}

function displayUnits(text: string): number {
  let units = 0;
  for (const character of text) {
    // CJK, Hangul, fullwidth forms, and other wide characters.
    units += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/u.test(character)
      ? 2
      : 1;
  }
  return units;
}

/**
 * Top-left corner for a new Card of `size`: centered on the view, or left-aligned
 * below the selection, then moved further down past every Card it would overlap.
 * Groups are not obstacles: a Card may land inside one.
 */
export function placeNewCard(
  size: { width: number; height: number },
  anchor: Anchor,
  obstacles: readonly Rect[],
  gap: number = CARD_GAP,
): { x: number; y: number } {
  const x = anchor.kind === "center" ? anchor.x - size.width / 2 : anchor.rect.x;
  let y = anchor.kind === "center"
    ? anchor.y - size.height / 2
    : anchor.rect.y + anchor.rect.height + gap;

  // Each pass moves below at least one obstacle, so it ends within obstacles.length passes.
  for (let pass = 0; pass <= obstacles.length; pass += 1) {
    const candidate = { x, y, width: size.width, height: size.height };
    const blocking = obstacles.filter((rect) => overlaps(candidate, rect, gap));
    if (blocking.length === 0) { break; }
    y = Math.max(...blocking.map((rect) => rect.y + rect.height)) + gap;
  }
  return { x: Math.round(x), y: Math.round(y) };
}

/** True when the rectangles come closer than `gap` on both axes. */
export function overlaps(a: Rect, b: Rect, gap = 0): boolean {
  return a.x < b.x + b.width + gap
    && b.x < a.x + a.width + gap
    && a.y < b.y + b.height + gap
    && b.y < a.y + a.height + gap;
}

export function boundingRect(rects: readonly Rect[]): Rect {
  const minX = Math.min(...rects.map((rect) => rect.x));
  const minY = Math.min(...rects.map((rect) => rect.y));
  const maxX = Math.max(...rects.map((rect) => rect.x + rect.width));
  const maxY = Math.max(...rects.map((rect) => rect.y + rect.height));
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** Top to bottom, then left to right. */
export function readingOrder<T extends Rect>(rects: readonly T[]): T[] {
  return [...rects].sort((a, b) => a.y - b.y || a.x - b.x);
}

export type MergeResult =
  | { ok: true; data: CanvasData; keptID: string; merged: number }
  | { ok: false; reason: "too-few" | "not-text" };

/**
 * Merge text Cards `ids` into the first of them in reading order: texts joined by
 * blank lines, that Card's position and color kept, the others removed, and their
 * edges moved onto the kept Card. Edges between merged Cards are dropped, and an
 * edge that would repeat an existing one between the same ends is dropped too.
 */
export function mergeTextCards(data: CanvasData, ids: readonly string[]): MergeResult {
  const wanted = new Set(ids);
  const selected = data.nodes.filter((node) => wanted.has(node.id));
  if (selected.length < 2) { return { ok: false, reason: "too-few" }; }
  if (!selected.every(isTextNode)) { return { ok: false, reason: "not-text" }; }

  const ordered = readingOrder(selected as CanvasTextData[]);
  const kept = ordered[0];
  const removed = new Set(ordered.slice(1).map((node) => node.id));
  const text = ordered
    .map((node) => node.text.trim())
    .filter((part) => part.length > 0)
    .join("\n\n");
  const width = Math.max(...ordered.map((node) => node.width));
  const mergedNode: CanvasTextData = {
    ...kept,
    text,
    width,
    height: Math.max(kept.height, estimateCardHeight(text, width)),
  };

  const nodes: AllCanvasNodeData[] = [];
  for (const node of data.nodes) {
    if (node.id === kept.id) { nodes.push(mergedNode); }
    else if (!removed.has(node.id)) { nodes.push(node); }
  }

  const edges: CanvasEdgeData[] = [];
  const seen = new Set<string>();
  for (const edge of data.edges) {
    const fromNode = removed.has(edge.fromNode) ? kept.id : edge.fromNode;
    const toNode = removed.has(edge.toNode) ? kept.id : edge.toNode;
    const touchesMerge = wanted.has(edge.fromNode) || wanted.has(edge.toNode);
    if (touchesMerge && fromNode === kept.id && toNode === kept.id) { continue; }

    const signature = `${fromNode}\u0000${toNode}\u0000${edge.label ?? ""}`;
    if (touchesMerge && seen.has(signature)) { continue; }
    seen.add(signature);
    edges.push(fromNode === edge.fromNode && toNode === edge.toNode
      ? edge
      : { ...edge, fromNode, toNode });
  }

  return { ok: true, data: { ...data, nodes, edges }, keptID: kept.id, merged: ordered.length };
}

function isTextNode(node: AllCanvasNodeData): node is CanvasTextData {
  return node.type === "text" && typeof (node as CanvasTextData).text === "string";
}

/** A 16-hex-digit id, the form Obsidian gives Canvas nodes, unused in `taken`. */
export function newNodeID(taken: ReadonlySet<string>, random: () => number = Math.random): string {
  for (;;) {
    let id = "";
    for (let index = 0; index < 16; index += 1) {
      id += Math.floor(random() * 16).toString(16);
    }
    if (!taken.has(id)) { return id; }
  }
}

// --- Runtime slice ------------------------------------------------------------

export interface CanvasRuntimeNode {
  id?: string;
  getData?: () => Record<string, unknown>;
}

export interface CanvasRuntime {
  selection?: Set<unknown>;
  nodes?: Map<string, unknown>;
  getData?: () => CanvasData;
  setData?: (data: CanvasData) => void;
  importData?: (data: CanvasData) => void;
  pushHistory?: (data: CanvasData) => void;
  requestSave?: () => void;
  getViewportBBox?: () => BBox;
  panIntoView?: (bbox: BBox) => void;
  selectOnly?: (node: unknown) => void;
  x?: number;
  y?: number;
}

export interface CanvasView extends ItemView {
  canvas?: CanvasRuntime;
}

/** What `editorInfoField` holds for an editor inside a Canvas text Card. */
export interface CanvasEditorInfo {
  node?: unknown;
}

export type AddStatus = "inserted" | "unsupported" | "error";

/**
 * "Add to the map": a new text Card centered in the view, or below the selected
 * Cards, moved down until it overlaps no other Card.
 */
export function addCardToMap(canvas: CanvasRuntime, text: string): AddStatus {
  try {
    const data = canvas.getData?.();
    if (!data || (!canvas.importData && !canvas.setData)) { return "unsupported"; }

    const selected = selectedRects(canvas);
    const anchor = selected.length > 0
      ? { kind: "below" as const, rect: boundingRect(selected) }
      : viewCenter(canvas);
    if (!anchor) { return "unsupported"; }

    const size = { width: CARD_WIDTH, height: estimateCardHeight(text) };
    const obstacles = data.nodes.filter((node) => node.type !== "group");
    const position = placeNewCard(size, anchor, obstacles);
    const node: CanvasTextData = {
      id: newNodeID(new Set(data.nodes.map((existing) => existing.id))),
      type: "text",
      text,
      ...position,
      ...size,
    };

    if (canvas.importData) {
      canvas.importData({ nodes: [node], edges: [] });
    } else {
      canvas.setData?.({ ...data, nodes: [...data.nodes, node] });
    }
    canvas.pushHistory?.(canvas.getData?.() ?? data);
    canvas.requestSave?.();
    revealIfOffscreen(canvas, node);
    return "inserted";
  } catch (error) {
    console.error("UniZero: add Card to the Canvas", error);
    return "error";
  }
}

export type MergeStatus = "merged" | "too-few" | "not-text" | "unsupported" | "error";

/** Merge the selected text Cards; see `mergeTextCards`. */
export function mergeSelectedCards(canvas: CanvasRuntime): { status: MergeStatus; merged?: number } {
  try {
    const data = canvas.getData?.();
    if (!data || !canvas.setData) { return { status: "unsupported" }; }

    const result = mergeTextCards(data, selectedNodeIDs(canvas));
    if (!result.ok) { return { status: result.reason }; }

    canvas.setData(result.data);
    canvas.pushHistory?.(canvas.getData?.() ?? result.data);
    canvas.requestSave?.();
    const kept = canvas.nodes?.get(result.keptID);
    if (kept) { canvas.selectOnly?.(kept); }
    return { status: "merged", merged: result.merged };
  } catch (error) {
    console.error("UniZero: merge Canvas Cards", error);
    return { status: "error" };
  }
}

/** Number of selected text Cards, for showing the merge action only when it applies. */
export function selectedTextCardCount(canvas: CanvasRuntime): number {
  return selectedNodeData(canvas).filter((data) => data.type === "text").length;
}

function selectedNodeData(canvas: CanvasRuntime): Record<string, unknown>[] {
  const result: Record<string, unknown>[] = [];
  for (const entry of canvas.selection ?? []) {
    const data = (entry as CanvasRuntimeNode | null)?.getData?.();
    // Edges in the selection carry fromNode/toNode instead of a position.
    if (data && typeof data.id === "string" && isRectData(data)) { result.push(data); }
  }
  return result;
}

function selectedNodeIDs(canvas: CanvasRuntime): string[] {
  return selectedNodeData(canvas).map((data) => data.id as string);
}

function selectedRects(canvas: CanvasRuntime): Rect[] {
  return selectedNodeData(canvas) as unknown as Rect[];
}

function isRectData(data: Record<string, unknown>): boolean {
  return ["x", "y", "width", "height"].every((key) => typeof data[key] === "number");
}

function viewCenter(canvas: CanvasRuntime): Anchor | null {
  const bbox = canvas.getViewportBBox?.();
  if (bbox && [bbox.minX, bbox.minY, bbox.maxX, bbox.maxY].every(Number.isFinite)) {
    return { kind: "center", x: (bbox.minX + bbox.maxX) / 2, y: (bbox.minY + bbox.maxY) / 2 };
  }
  if (Number.isFinite(canvas.x) && Number.isFinite(canvas.y)) {
    return { kind: "center", x: canvas.x as number, y: canvas.y as number };
  }
  return null;
}

function revealIfOffscreen(canvas: CanvasRuntime, rect: Rect): void {
  const viewport = canvas.getViewportBBox?.();
  if (!viewport || !canvas.panIntoView) { return; }
  const bbox = { minX: rect.x, minY: rect.y, maxX: rect.x + rect.width, maxY: rect.y + rect.height };
  const visible = bbox.minX >= viewport.minX && bbox.maxX <= viewport.maxX
    && bbox.minY >= viewport.minY && bbox.maxY <= viewport.maxY;
  if (!visible) { canvas.panIntoView(bbox); }
}
