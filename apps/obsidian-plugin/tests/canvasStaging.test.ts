import { describe, expect, it } from "vitest";
import type { AllCanvasNodeData, CanvasData, CanvasGroupData, CanvasTextData } from "obsidian/canvas";
import { scanCanvasLinks } from "@unizero/links";
import {
  annotationKeys,
  appendToLinkParagraph,
  applyStaging,
  cardPaper,
  escapeBlockStart,
  GROUP_PADDING,
  STAGING_GROUP_LABEL,
  stagedExcerpt,
  type StagingEntry,
} from "../src/capture/stagingArea";
import { CARD_GAP } from "../src/capture/canvasCard";

const X = { libraryID: 1, itemKey: "PAPERX01" };
const A = { libraryID: 1, itemKey: "PAPERA01" };
const B = { libraryID: 1, itemKey: "PAPERB01" };
const headingOf = (ref: { itemKey: string }, label = ref.itemKey) => `[${label}](unizero://paper/1/${ref.itemKey})`;
const pdf = (annotation: string, page = 3) => `zotero://open-pdf/library/items/PDFKEY01?page=${page}&annotation=${annotation}`;

function entry(target: { libraryID: number; itemKey: string }, annotationKey: string, comment?: string): StagingEntry {
  return {
    target,
    heading: headingOf(target),
    annotationKey,
    excerpt: stagedExcerpt(`Quote ${annotationKey}`, "p. 3", pdf(annotationKey), comment),
  };
}

function text(id: string, body: string, x: number, y: number, width = 360, height = 80): CanvasTextData {
  return { id, type: "text", text: body, x, y, width, height };
}
function group(id: string, x: number, y: number, width: number, height: number, label?: string): CanvasGroupData {
  return { id, type: "group", x, y, width, height, ...(label ? { label } : {}) };
}
const canvas = (...nodes: AllCanvasNodeData[]): CanvasData => ({ nodes, edges: [] });
const node = (data: CanvasData, id: string) => data.nodes.find((candidate) => candidate.id === id)!;
const cardFor = (data: CanvasData, ref: { itemKey: string }) =>
  data.nodes.find((candidate) => candidate.type === "text" && cardPaper((candidate as CanvasTextData).text)?.itemKey === ref.itemKey) as CanvasTextData;
const inside = (outer: AllCanvasNodeData, inner: AllCanvasNodeData) =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
let seed = 0;
const random = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);

describe("which Card is a paper's", () => {
  it("is the text Card whose first line is exactly a link to the paper", () => {
    expect(cardPaper(`${headingOf(A, "Lee & Wu, 2020")}\n“q” [p. 3](${pdf("N1")})`)).toEqual(A);
    expect(cardPaper(`\n  ${headingOf(A)}  \nmore`)).toEqual(A);
    // Any of the paper's files counts as the paper.
    expect(cardPaper("[Lee](unizero://paper/1/PAPERA01.pdf?page=4)")).toEqual(A);
  });

  it("is never decided by text around the link, a later line, or a render-only link", () => {
    expect(cardPaper(`See ${headingOf(A)}`)).toBeUndefined();
    expect(cardPaper(`${headingOf(A)} and ${headingOf(B)}`)).toBeUndefined();
    expect(cardPaper(`Paper A\n${headingOf(A)}`)).toBeUndefined();
    expect(cardPaper('[A](unizero://paper/1/PAPERA01 "nocite")')).toBeUndefined();
    expect(cardPaper("[PAPERA01](https://example.com)")).toBeUndefined();
  });

  it("reads the annotations its PDF links quote", () => {
    expect(annotationKeys(`a [p. 3](${pdf("N1")}) b [p. 4](${pdf("N2", 4)}) [x](zotero://select/library/items/N3)`))
      .toEqual(new Set(["N1", "N2"]));
  });
});

describe("staged highlights", () => {
  it("are written in the excerpt form, comment on the next line", () => {
    expect(stagedExcerpt("Momentum\n  persists.", "p. 17", pdf("N1", 17), "Compare\n\nwith B"))
      .toBe(`“Momentum persists.” [p. 17](${pdf("N1", 17)})\nCompare\nwith B`);
    expect(stagedExcerpt("x", "p. [ii]", pdf("N1"))).toBe(`“x” [p. \\[ii\\]](${pdf("N1")})`);
  });

  it("escape comment lines that would start a new block", () => {
    for (const [line, escaped] of [
      ["# Heading", "\\# Heading"], ["> quote", "\\> quote"], ["- item", "\\- item"], ["* item", "\\* item"],
      ["1. first", "1\\. first"], ["2) second", "2\\) second"], ["---", "\\---"], ["===", "\\==="],
      ["```js", "\\```js"], ["<div>", "\\<div>"], ["  # indented", "  \\# indented"],
    ]) { expect(escapeBlockStart(line)).toBe(escaped); }
    for (const line of ["#hashtag", "*emphasis*", "1990 was a year", "-5 degrees", "plain"]) {
      expect(escapeBlockStart(line)).toBe(line);
    }
  });

  it("join the paragraph of the Card's link, before the user's own paragraphs", () => {
    const card = `${headingOf(A)}\n${stagedExcerpt("one", "p. 3", pdf("N1"))}\n\nMy own note.`;
    const next = appendToLinkParagraph(card, stagedExcerpt("two", "p. 5", pdf("N2", 5), "- why it matters"));
    expect(next).toBe(`${headingOf(A)}\n“one” [p. 3](${pdf("N1")})\n“two” [p. 5](${pdf("N2", 5)})\n\\- why it matters\n\nMy own note.`);
    const [link] = scanCanvasLinks(JSON.stringify(canvas(text("a", next, 0, 0))));
    expect(link.unit?.pdf).toEqual([pdf("N1"), pdf("N2", 5)]);
  });

  it("go to the end as a paragraph of their own when the link's paragraph cannot hold them", () => {
    const card = `${headingOf(A)}\n- a list the user started`;
    const excerpt = stagedExcerpt("two", "p. 5", pdf("N2", 5));
    expect(appendToLinkParagraph(card, excerpt)).toBe(`${card}\n\n${excerpt}`);
  });
});

describe("applying staged highlights to a Canvas", () => {
  it("creates the staging Group with the Key Card first and one Card per paper", () => {
    const result = applyStaging(canvas(), X, [entry(A, "N1", "why"), entry(X, "N2"), entry(A, "N3")], random);
    expect(result).toMatchObject({ changed: true, added: 3, skipped: 0 });
    const staging = result.data.nodes.find((candidate) => candidate.type === "group") as CanvasGroupData;
    expect(staging).toMatchObject({ label: STAGING_GROUP_LABEL, x: 0, y: 0 });
    const key = cardFor(result.data, X), cardA = cardFor(result.data, A);
    expect(key.y).toBe(GROUP_PADDING);
    expect(cardA.y).toBe(key.y + key.height + CARD_GAP);
    expect(inside(staging, key) && inside(staging, cardA)).toBe(true);
    expect(staging.y + staging.height).toBe(cardA.y + cardA.height + GROUP_PADDING);
    expect(cardA.text).toBe(`${headingOf(A)}\n“Quote N1” [p. 3](${pdf("N1")})\nwhy\n“Quote N3” [p. 3](${pdf("N3")})`);

    // Card A is one X→A mention carrying every PDF anchor.
    const links = scanCanvasLinks(JSON.stringify(result.data)).filter((link) => link.nodeId === cardA.id);
    expect(links).toHaveLength(1);
    expect(links[0].unit?.pdf).toEqual([pdf("N1"), pdf("N3")]);
  });

  it("skips a highlight its Card already quotes and changes nothing", () => {
    const first = applyStaging(canvas(), X, [entry(A, "N1")], random).data;
    const again = applyStaging(first, X, [entry(A, "N1")], random);
    expect(again).toMatchObject({ changed: false, added: 0, skipped: 1 });
    expect(again.data).toBe(first);
  });

  it("follows a Card dragged out of the Group, and puts new papers in the Group", () => {
    const staging = group("g", 0, 0, 400, 140, STAGING_GROUP_LABEL);
    const key = text("x", headingOf(X), 20, 20);
    const outside = text("a", `${headingOf(A)}\n“old” [p. 1](${pdf("N0", 1)})`, 900, 500);
    const result = applyStaging(canvas(staging, key, outside), X, [entry(A, "N1"), entry(B, "N2")], random);
    const cardA = node(result.data, "a") as CanvasTextData;
    expect(cardA.text).toContain("“Quote N1”");
    expect(cardA.x).toBe(900);
    const cardB = cardFor(result.data, B);
    const grown = node(result.data, "g");
    expect(inside(grown, cardB)).toBe(true);
    expect(cardB.y).toBe(20 + 80 + CARD_GAP);
    expect(result.data.nodes.filter((candidate) => candidate.type === "group")).toHaveLength(1);
  });

  it("identifies Card A by its link, never by its title", () => {
    const decoy = text("decoy", `PAPERA01\n[PAPERA01](unizero://paper/1/PAPERB01)`, 0, 0);
    const result = applyStaging(canvas(decoy), X, [entry(A, "N1")], random);
    expect((node(result.data, "decoy") as CanvasTextData).text).not.toContain("N1");
    expect(cardFor(result.data, A)).toBeDefined();
  });

  it("pushes the Cards below a growing Card down and grows the Group, clearing what lies below it", () => {
    const staging = group("g", 0, 0, 400, 260, "Reading");
    const cardA = text("a", headingOf(A), 20, 20, 360, 60);
    const cardB = text("b", headingOf(B), 20, 100, 360, 60);
    const loose = text("loose", "A note under the Group", 0, 300, 200, 60);
    const aside = text("aside", "Beside the Group", 600, 100, 200, 60);
    const long = "A long highlight that wraps over many lines in a Card of this width. ".repeat(12);
    const result = applyStaging(canvas(staging, cardA, cardB, loose, aside), X,
      [{ ...entry(A, "N1"), excerpt: stagedExcerpt(long, "p. 3", pdf("N1")) }], random);
    const a = node(result.data, "a"), b = node(result.data, "b"), g = node(result.data, "g");
    expect(a.height).toBeGreaterThan(60);
    expect(b.y).toBe(a.y + a.height + CARD_GAP);
    expect(g.y + g.height).toBe(b.y + b.height + GROUP_PADDING);
    expect(inside(g, a) && inside(g, b)).toBe(true);
    // The note under the Group moves out of its way; the one beside it stays.
    expect(node(result.data, "loose").y).toBe(g.y + g.height + CARD_GAP);
    expect(node(result.data, "aside")).toEqual(aside);
  });

  it("inserts the Key Card at the top of the Group, moving the Cards there down", () => {
    const staging = group("g", 0, 0, 400, 120, STAGING_GROUP_LABEL);
    const cardA = text("a", headingOf(A), 20, 20, 360, 80);
    const result = applyStaging(canvas(staging, cardA), X, [entry(X, "N1")], random);
    const key = cardFor(result.data, X), a = node(result.data, "a");
    expect(key.y).toBe(20);
    expect(a.y).toBe(key.y + key.height + CARD_GAP);
    expect(inside(node(result.data, "g"), a)).toBe(true);
  });

  it("chooses the Group holding paper Cards over an empty one with the default label", () => {
    const empty = group("empty", 1000, 0, 400, 100, STAGING_GROUP_LABEL);
    const holding = group("holding", 0, 0, 400, 140, "My papers");
    const cardA = text("a", headingOf(A), 20, 20);
    const result = applyStaging(canvas(empty, holding, cardA), X, [entry(B, "N1")], random);
    expect(inside(node(result.data, "holding"), cardFor(result.data, B))).toBe(true);
    expect(node(result.data, "empty")).toEqual(empty);
  });

  it("uses a Group with the default label before creating one, and moves a nested Group with its Cards", () => {
    const outer = group("outer", 0, 0, 800, 400);
    const staging = group("g", 20, 20, 400, 140, STAGING_GROUP_LABEL);
    const inner = group("inner", 20, 200, 400, 120, "Below");
    const note = text("note", "Inside the lower Group", 40, 220, 300, 60);
    const result = applyStaging(canvas(outer, staging, inner, note), X, [entry(A, "N1"), entry(B, "N2")], random);
    const g = node(result.data, "g"), a = cardFor(result.data, A), b = cardFor(result.data, B);
    expect(inside(g, a) && inside(g, b)).toBe(true);
    const movedInner = node(result.data, "inner"), movedNote = node(result.data, "note");
    expect(movedInner.y).toBeGreaterThanOrEqual(g.y + g.height + CARD_GAP);
    expect(movedNote.y - movedInner.y).toBe(20);
    expect(inside(node(result.data, "outer"), movedInner)).toBe(true);
  });
});
