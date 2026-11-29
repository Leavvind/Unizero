import { describe, expect, it } from "vitest";
import { scanCanvasLinks, scanDocumentLinks } from "@unizero/links";
import { PaperLinkIndex, type PaperNote } from "../src/modules/paperLinkIndex";
import type { VaultNoteGroup } from "../src/modules/vaultMentionIndex";
import { backwardRows, fileActions, forwardRows, sectionSummary } from "../src/ui/paperSectionModel";

const note = (itemKey: string, attachmentKey: string, purpose: "raw" | "canvas"): PaperNote =>
  ({ libraryID: 1, itemKey, attachmentKey, purpose, title: `${itemKey} ${purpose}` });

function built(): PaperLinkIndex {
  const index = new PaperLinkIndex();
  index.put(note("AKEY0001", "RAWA0001", "raw"), "f1",
    scanDocumentLinks("Intro.\n\nBuilds on [B](unizero://paper/1/BKEY0001)."), 100);
  index.put(note("AKEY0001", "CANA0001", "canvas"), "f2",
    scanCanvasLinks(JSON.stringify({ nodes: [{ id: "card", type: "text", text: "See [B](unizero://paper/1/BKEY0001)" }], edges: [] })), 200);
  index.put(note("DKEY0001", "RAWD0001", "raw"), "f3", scanDocumentLinks("Cites [A](unizero://paper/1/AKEY0001)."), 300);
  return index;
}

describe("item-pane section model", () => {
  it("offers Convert only for a paper with a PDF and no Raw", () => {
    expect(fileActions({ hasPDF: true, hasRaw: false, hasCanvas: false })).toEqual({ raw: "convert", canvas: "create" });
    expect(fileActions({ hasPDF: false, hasRaw: false, hasCanvas: true })).toEqual({ raw: "none", canvas: "open" });
    expect(fileActions({ hasPDF: true, hasRaw: true, hasCanvas: false }, { converting: true, creating: true }))
      .toEqual({ raw: "open", canvas: "creating" });
    expect(fileActions({ hasPDF: true, hasRaw: false, hasCanvas: false }, { converting: true }).raw).toBe("converting");
  });

  it("lists forward links with passages located in this paper's own Raw and Canvas", () => {
    const rows = forwardRows(built().references({ libraryID: 1, itemKey: "AKEY0001" }));
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({ kind: "paper", key: "1:BKEY0001", count: 2 });
    if (row.kind !== "paper") { throw new Error("expected a paper row"); }
    expect(row.passages.map((each) => [each.source.purpose, each.source.itemKey, each.source.attachmentKey, each.line, each.nodeId]))
      .toEqual([["canvas", "AKEY0001", "CANA0001", 0, "card"], ["raw", "AKEY0001", "RAWA0001", 2, undefined]]);
  });

  it("lists backward links from other papers' Raw, then Vault notes at their first mention", () => {
    const notes: VaultNoteGroup[] = [{
      note: { vaultID: "v1", vaultName: "Vault", path: "dir/Note.md", title: "Note", format: "md" },
      mentions: [
        { note: { vaultID: "v1", vaultName: "Vault", path: "dir/Note.md", title: "Note", format: "md" }, cited: { libraryID: 1, itemKey: "AKEY0001" }, line: 4, text: "x", pdf: [] },
        { note: { vaultID: "v1", vaultName: "Vault", path: "dir/Note.md", title: "Note", format: "md" }, cited: { libraryID: 1, itemKey: "AKEY0001" }, line: 9, text: "y", pdf: [] },
      ],
    }];
    const rows = backwardRows(built().citations({ libraryID: 1, itemKey: "AKEY0001" }), notes);
    expect(rows.map((row) => [row.kind, row.key, row.count])).toEqual([["paper", "1:DKEY0001", 1], ["note", "vault:v1:dir/Note.md", 2]]);
    const [paper, vault] = rows;
    if (paper.kind !== "paper" || vault.kind !== "note") { throw new Error("unexpected row kinds"); }
    expect(paper.passages[0].source).toEqual({ libraryID: 1, itemKey: "DKEY0001", attachmentKey: "RAWD0001", purpose: "raw" });
    expect(vault.line).toBe(4);
  });

  it("summarises the folded section only when something links", () => {
    expect(sectionSummary(0, 0)).toBe("");
    expect(sectionSummary(3, 0)).toBe("→ 3 · ← 0");
  });
});
