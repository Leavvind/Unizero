import { describe, expect, it } from "vitest";
import {
  matchesQuery,
  moveSelection,
  paperCredit,
  pickerRows,
  type PickerPaper,
  type PickerRow,
} from "../src/ui/linkPickerModel";

const paper = (itemKey: string, title: string, authors: string[], year?: string): PickerPaper =>
  ({ libraryID: 1, itemKey, title, authors, ...(year ? { year } : {}) });

const X = paper("PAPERX01", "Momentum crashes", ["Kent Daniel", "Tobias Moskowitz"], "2016");
const A = paper("PAPERA01", "Returns to buying winners", ["Narasimhan Jegadeesh", "Sheridan Titman"], "1993");
const B = paper("PAPERB01", "Value and momentum everywhere", ["Cliff Asness", "Tobias Moskowitz", "Lasse Pedersen"], "2013");
const C = paper("PAPERC01", "Time series momentum", ["Tobias Moskowitz", "Yao Ooi", "Lasse Pedersen"], "2012");

const summary = (rows: PickerRow[]) => rows.map((row) =>
  row.kind === "paper" ? `${row.isKey ? "key" : "paper"}:${row.paper.itemKey}` : `${row.kind}:${row.text}`);

describe("Link to paper picker", () => {
  it("puts the paper itself first as its Key, then its References in the library", () => {
    const rows = pickerRows(X, { status: "ready", loaded: true, papers: [B, X, A] }, "", { status: "idle" });
    expect(summary(rows)).toEqual([
      "key:PAPERX01",
      "heading:References in this library",
      // Sorted by first author (Asness, Jegadeesh); the paper itself is never listed twice.
      "paper:PAPERB01",
      "paper:PAPERA01",
    ]);
    expect(rows[0]).toMatchObject({ primary: "This paper (Key)", secondary: "Daniel & Moskowitz, 2016 — Momentum crashes" });
  });

  it("explains an empty References section instead of hiding it", () => {
    expect(summary(pickerRows(X, { status: "loading" }, "", { status: "idle" }))[2]).toBe("note:Reading cached References…");
    expect(summary(pickerRows(X, { status: "ready", loaded: false, papers: [] }, "", { status: "idle" }))[2])
      .toMatch(/^note:No References are cached/);
    expect(summary(pickerRows(X, { status: "ready", loaded: true, papers: [] }, "", { status: "idle" }))[2])
      .toBe("note:None of its cached References is in this library.");
  });

  it("filters References by the query and adds library search hits not already listed", () => {
    const references = { status: "ready" as const, loaded: true, papers: [A, B] };
    const searching = pickerRows(X, references, "momentum", { status: "searching" });
    expect(summary(searching)).toEqual([
      "key:PAPERX01", "heading:References in this library", "paper:PAPERB01", "heading:Search this library", "note:Searching…",
    ]);
    const found = pickerRows(X, references, "momentum", { status: "ready", papers: [X, B, C] });
    expect(summary(found)).toEqual([
      "key:PAPERX01", "heading:References in this library", "paper:PAPERB01", "heading:Search this library", "paper:PAPERC01",
    ]);
    const none = pickerRows(X, references, "zzz", { status: "ready", papers: [] });
    expect(summary(none)).toEqual([
      "key:PAPERX01", "heading:References in this library", "note:No reference matches.",
      "heading:Search this library", "note:No other paper matches.",
    ]);
  });

  it("matches every word of the query against title, authors, and year", () => {
    expect(matchesQuery(B, "asness 2013")).toBe(true);
    expect(matchesQuery(B, "asness 2014")).toBe(false);
    expect(paperCredit(B)).toBe("Asness et al., 2013");
    expect(paperCredit(paper("K", "Untitled note", []))).toBe("Untitled note");
  });

  it("moves the selection over papers only", () => {
    const rows = pickerRows(X, { status: "ready", loaded: true, papers: [A, B] }, "", { status: "idle" });
    expect(moveSelection(rows, -1, 1)).toBe(0);
    expect(moveSelection(rows, 0, 1)).toBe(2);
    expect(moveSelection(rows, 2, -1)).toBe(0);
    expect(moveSelection(rows, 3, 1)).toBe(3);
  });
});
