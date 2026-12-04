/**
 * The staging area of a paper's Canvas (docs/UNICONNECTION.md §8): highlights of
 * paper X that the user linked to paper A in Zotero's reader land in Card A of X's
 * Canvas — the text Card whose first line is exactly a link to A. Cards for new
 * papers go into one Group, stacked top to bottom; X's own Card (its Key) goes
 * first.
 *
 * Pure: everything here is a function of Obsidian's documented Canvas data, so the
 * same code serves an open Canvas (through its runtime) and a closed one (its file).
 * Identity comes only from parsed `unizero://` links (`libraryID` + `itemKey`),
 * never from labels or titles; Group membership, as in Obsidian, only from position.
 */

import type { AllCanvasNodeData, CanvasData, CanvasGroupData, CanvasTextData } from "obsidian/canvas";
import { parsePdfAnchor, samePaper, scanDocumentLinks, type PaperRef } from "@unizero/links";
import { CARD_GAP, CARD_WIDTH, estimateCardHeight, newNodeID, readingOrder, type Rect } from "./canvasCard";
import { formatExcerpt } from "./excerpt";
import type { BridgeStagedHighlight } from "../bridge";
import { citationText } from "../citation";

/** The label of a staging Group UniZero creates; an existing Group with it is used first. */
export const STAGING_GROUP_LABEL = "Linked papers";
/** Space between a Group's edge and the Cards inside it. */
export const GROUP_PADDING = 20;
/** Staged Cards keep growing well past an ordinary new Card before they scroll. */
const MAX_STAGED_CARD_HEIGHT = 2000;
const MIN_CARD_WIDTH = 160;
const EPSILON = 1;

/** One highlight for one paper's Card. */
export interface StagingEntry {
  /** A: whose Card the highlight goes into. */
  target: PaperRef;
  /** The first line of a new Card A: the same `@` link the plugin's completion writes. */
  heading: string;
  /** The Zotero annotation, so the same highlight is never added to its Card twice. */
  annotationKey: string;
  /** The highlight: quote and page link, then its comment. */
  excerpt: string;
}

export interface StagingOutcome {
  data: CanvasData;
  changed: boolean;
  /** Entries written into a Card, and entries whose highlight its Card already held. */
  added: number;
  skipped: number;
}

/** The paper a text Card is for: its first line is exactly one counted link to that paper. */
export function cardPaper(text: string): PaperRef | undefined {
  const first = text.trimStart().split("\n", 1)[0].trim();
  if (!first) { return undefined; }
  const links = scanDocumentLinks(first);
  if (links.length !== 1) { return undefined; }
  const [link] = links;
  if (link.from !== 0 || link.to !== first.length || link.nocite || link.target.kind !== "paper") { return undefined; }
  return { libraryID: link.target.libraryID, itemKey: link.target.itemKey };
}

const PDF_LINK = /zotero:\/\/open-pdf\/[^\s)\]>"'<]+/g;

/** Keys of the Zotero annotations a text's `zotero://open-pdf` links point at. */
export function annotationKeys(text: string): Set<string> {
  const keys = new Set<string>();
  for (const match of text.matchAll(PDF_LINK)) {
    const key = parsePdfAnchor(match[0])?.annotationKey;
    if (key) { keys.add(key); }
  }
  return keys;
}

/** Whether the first link in `text` has every PDF link of `excerpt` in its evidence unit. */
function linkUnitHolds(text: string, excerpt: string): boolean {
  const wanted = [...excerpt.matchAll(PDF_LINK)].map((match) => match[0]);
  const pdf = scanDocumentLinks(text)[0]?.unit?.pdf ?? [];
  return wanted.every((url) => pdf.includes(url));
}

/**
 * `text` with `excerpt` on new lines at the end of the Card's first paragraph — the
 * one its link to the paper opens — so the excerpt's PDF link joins that link's
 * evidence unit (packages/links: each paragraph of a Card is a unit of its own).
 * A Card whose first block is not a plain paragraph gets the excerpt as a new
 * paragraph at its end instead.
 */
export function appendToLinkParagraph(text: string, excerpt: string): string {
  const lines = text.split("\n");
  let end = 0;
  while (end < lines.length && !lines[end].trim()) { end += 1; }
  while (end + 1 < lines.length && lines[end + 1].trim()) { end += 1; }
  const candidate = [...lines.slice(0, end + 1), excerpt, ...lines.slice(end + 1)].join("\n");
  if (linkUnitHolds(candidate, excerpt)) { return candidate; }
  return `${text.replace(/\s+$/, "")}\n\n${excerpt}`;
}

/**
 * A comment line with a backslash before what would make it start a new block —
 * a heading, quote, list item, fence, rule, setext underline, or HTML block — so it
 * stays in the paragraph. It reads the same; only that one character is escaped.
 */
export function escapeBlockStart(line: string): string {
  const indent = /^ {0,3}/.exec(line)![0];
  const rest = line.slice(indent.length);
  if (/^(?:#{1,6}(?:\s|$)|[>]|[-+*](?:\s|$)|```|~~~|<|=+\s*$|([-*_])\s*(?:\1\s*){2,}$)/.test(rest)) {
    return `${indent}\\${rest}`;
  }
  const ordered = /^(\d{1,9})([.)])(\s|$)/.exec(rest);
  return ordered ? `${indent}${ordered[1]}\\${rest.slice(ordered[1].length)}` : line;
}

/**
 * One highlight in the existing `formatExcerpt` form — `“quote” [p. N](zotero://open-pdf/…)`,
 * its comment on the next line — kept to lines that stay inside one paragraph:
 * the quote on one line, blank comment lines dropped, and a comment line that
 * would start a new block escaped.
 */
export function stagedExcerpt(quote: string, label: string, link: string, comment?: string): string {
  const content = `“${quote.replace(/\s+/g, " ").trim().replace(/`/g, "\\`")}”`;
  const note = (comment || "").split(/\r?\n/).filter((line) => line.trim())
    .map((line) => escapeBlockStart(line.trimEnd())).join("\n");
  return formatExcerpt({ content, label: label.replace(/[[\]\\]/g, "\\$&"), link, ...(note ? { comment: note } : {}) });
}

/**
 * A request from Zotero as an entry: Card A's first line is the `@` link the
 * plugin's completion writes, and the highlight is labelled with its printed page.
 */
export function stagingEntry(request: BridgeStagedHighlight): StagingEntry {
  const { target, annotation } = request;
  const page = annotation.pageLabel || (annotation.page ? String(annotation.page) : "");
  return {
    target: { libraryID: target.libraryID, itemKey: target.itemKey },
    heading: citationText(target),
    annotationKey: annotation.key,
    excerpt: stagedExcerpt(annotation.text, page ? `p. ${page}` : "PDF", annotation.link, annotation.comment),
  };
}

type Node = AllCanvasNodeData;

function contains(outer: Rect, inner: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height;
}

function overlapsHorizontally(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width;
}

const isGroup = (node: Node): node is CanvasGroupData => node.type === "group";
const isText = (node: Node): node is CanvasTextData => node.type === "text" && typeof (node as CanvasTextData).text === "string";
const bottom = (node: Rect) => node.y + node.height;

/**
 * The nodes being edited, with the Group each sits in. Membership is read once from
 * the positions as they were, and kept true while Cards move: a Group always grows
 * around what it holds, and moves with it.
 */
class Layout {
  readonly nodes: Node[];
  private readonly parents = new Map<string, string | undefined>();
  private readonly papers = new Map<string, PaperRef | undefined>();

  constructor(nodes: readonly Node[]) {
    this.nodes = nodes.map((node) => ({ ...node }));
    const groups = this.nodes.filter(isGroup);
    const area = (rect: Rect) => rect.width * rect.height;
    for (const node of this.nodes) {
      // The innermost Group around the node; a strictly larger one, so two equal Groups never hold each other.
      let parent: CanvasGroupData | undefined;
      for (const group of groups) {
        if (group === node || area(group) <= area(node) || !contains(group, node)) { continue; }
        if (!parent || area(group) < area(parent)) { parent = group; }
      }
      this.parents.set(node.id, parent?.id);
    }
  }

  get ids(): Set<string> {
    return new Set(this.nodes.map((node) => node.id));
  }

  private byID(id: string): Node | undefined {
    return this.nodes.find((node) => node.id === id);
  }

  parentOf(node: Node): CanvasGroupData | undefined {
    const id = this.parents.get(node.id);
    const parent = id === undefined ? undefined : this.byID(id);
    return parent && isGroup(parent) ? parent : undefined;
  }

  childrenOf(group: CanvasGroupData | undefined): Node[] {
    return this.nodes.filter((node) => this.parents.get(node.id) === group?.id && node !== group);
  }

  paperOf(node: Node): PaperRef | undefined {
    if (!isText(node)) { return undefined; }
    if (!this.papers.has(node.id)) { this.papers.set(node.id, cardPaper(node.text)); }
    return this.papers.get(node.id);
  }

  add(node: Node, parent: CanvasGroupData | undefined, paper?: PaperRef): void {
    this.nodes.push(node);
    this.parents.set(node.id, parent?.id);
    if (paper) { this.papers.set(node.id, paper); }
  }

  /** Move a node down by `dy`, with everything a Group holds. */
  private moveTree(node: Node, dy: number): void {
    node.y += dy;
    if (isGroup(node)) {
      for (const child of this.childrenOf(node)) { this.moveTree(child, dy); }
    }
  }

  /**
   * After `node` grew downward from `oldBottom`: push the nodes below it, beside it
   * in the same Group (or on the open Canvas), down until they clear it, then let
   * that Group grow around it, which in turn pushes what lies below the Group.
   */
  makeRoom(node: Node, oldBottom: number): void {
    const newBottom = bottom(node);
    if (newBottom <= oldBottom) { return; }
    const parent = this.parentOf(node);
    const below = this.childrenOf(parent).filter((other) =>
      other !== node && other.y >= oldBottom - EPSILON && overlapsHorizontally(other, node));
    if (below.length) {
      const shift = newBottom + CARD_GAP - Math.min(...below.map((other) => other.y));
      if (shift > 0) { for (const other of below) { this.moveTree(other, shift); } }
    }
    if (parent) { this.fit(parent); }
  }

  /** Grow a Group until it holds its nodes with padding; it never shrinks. */
  fit(group: CanvasGroupData): void {
    const children = this.childrenOf(group);
    if (!children.length) { return; }
    const right = Math.max(...children.map((child) => child.x + child.width)) + GROUP_PADDING;
    if (right > group.x + group.width) { group.width = right - group.x; }
    const oldBottom = bottom(group);
    const needed = Math.max(...children.map(bottom)) + GROUP_PADDING;
    if (needed > oldBottom) {
      group.height = needed - group.y;
      this.makeRoom(group, oldBottom);
    }
  }

  /** Card A: a text Card whose first line links to A, preferably one inside `group`. */
  paperCard(paper: PaperRef, group: CanvasGroupData | undefined): CanvasTextData | undefined {
    const cards = readingOrder(this.nodes.filter(isText).filter((node) => {
      const linked = this.paperOf(node);
      return linked !== undefined && samePaper(linked, paper);
    }));
    return cards.find((card) => group && this.parentOf(card) === group) ?? cards[0];
  }

  /**
   * The staging Group: the one holding the most paper Cards (the Group with the Key
   * Card first, then one labelled STAGING_GROUP_LABEL), else any Group with that label.
   */
  stagingGroup(source: PaperRef): CanvasGroupData | undefined {
    const scores = new Map<CanvasGroupData, { key: boolean; cards: number }>();
    for (const node of this.nodes) {
      const paper = this.paperOf(node);
      const parent = paper && this.parentOf(node);
      if (!paper || !parent) { continue; }
      const score = scores.get(parent) ?? { key: false, cards: 0 };
      score.cards += 1;
      score.key ||= samePaper(paper, source);
      scores.set(parent, score);
    }
    const labelled = (group: CanvasGroupData) => group.label?.trim() === STAGING_GROUP_LABEL;
    const holding = readingOrder([...scores.keys()]).sort((a, b) => {
      const left = scores.get(a)!, right = scores.get(b)!;
      return Number(right.key) - Number(left.key) || right.cards - left.cards || Number(labelled(b)) - Number(labelled(a));
    });
    return holding[0] ?? readingOrder(this.nodes.filter(isGroup).filter(labelled))[0];
  }

  /** A new, empty staging Group to the right of everything on the Canvas. */
  createGroup(random: () => number): CanvasGroupData {
    const placed = this.nodes.filter((node) => [node.x, node.y, node.width, node.height].every(Number.isFinite));
    const x = placed.length ? Math.max(...placed.map((node) => node.x + node.width)) + 4 * CARD_GAP : 0;
    const y = placed.length ? Math.min(...placed.map((node) => node.y)) : 0;
    const group: CanvasGroupData = {
      id: newNodeID(this.ids, random), type: "group", label: STAGING_GROUP_LABEL,
      x: Math.round(x), y: Math.round(y), width: CARD_WIDTH + 2 * GROUP_PADDING, height: 2 * GROUP_PADDING,
    };
    this.add(group, undefined);
    return group;
  }
}

/**
 * Write `entries` into the Canvas of paper `source` (X): each highlight is added to
 * its paper's Card unless that Card already quotes the same annotation; a paper with
 * no Card gets a new one in the staging Group — X's own Card at the top, others at
 * the bottom. Cards below one that grows are pushed down, and the Group grows.
 */
export function applyStaging(
  data: CanvasData,
  source: PaperRef,
  entries: readonly StagingEntry[],
  random: () => number = Math.random,
): StagingOutcome {
  const layout = new Layout(data.nodes);
  let group: CanvasGroupData | undefined = layout.stagingGroup(source);
  let added = 0, skipped = 0;

  for (const entry of entries) {
    const card = layout.paperCard(entry.target, group);
    if (card) {
      if (annotationKeys(card.text).has(entry.annotationKey)) { skipped += 1; continue; }
      const oldBottom = bottom(card);
      card.text = appendToLinkParagraph(card.text, entry.excerpt);
      card.height = Math.max(card.height, estimateCardHeight(card.text, card.width, MAX_STAGED_CARD_HEIGHT));
      layout.makeRoom(card, oldBottom);
      added += 1;
      continue;
    }

    group ??= layout.createGroup(random);
    const children = layout.childrenOf(group);
    const inner = group.width - 2 * GROUP_PADDING;
    const width = inner >= CARD_WIDTH || inner < MIN_CARD_WIDTH ? CARD_WIDTH : inner;
    const text = `${entry.heading}\n${entry.excerpt}`;
    const isKey = samePaper(entry.target, source);
    const x = children.length ? Math.min(...children.map((child) => child.x)) : group.x + GROUP_PADDING;
    const y = !children.length ? group.y + GROUP_PADDING
      : isKey ? Math.min(group.y + GROUP_PADDING, ...children.map((child) => child.y))
      : Math.max(...children.map(bottom)) + CARD_GAP;
    const node: CanvasTextData = {
      id: newNodeID(layout.ids, random), type: "text", text,
      x: Math.round(x), y: Math.round(y), width, height: estimateCardHeight(text, width, MAX_STAGED_CARD_HEIGHT),
    };
    layout.add(node, group, entry.target);
    // The Key goes above the Cards already there, which move down to make room.
    if (isKey) { layout.makeRoom(node, node.y); } else { layout.fit(group); }
    added += 1;
  }

  return { data: added ? { ...data, nodes: layout.nodes } : data, changed: added > 0, added, skipped };
}
