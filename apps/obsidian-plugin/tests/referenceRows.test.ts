import { describe, expect, it } from "vitest";
import type { BridgeRelatedPaper } from "../src/bridge";
import { matchReferences, referenceMeta, referencePage, scholarSearchURL } from "../src/referenceRows";

const ref = (title: string, extra: Partial<BridgeRelatedPaper> = {}): BridgeRelatedPaper => ({
  title, authors: [], inLibrary: false, ...extra,
});

describe("matchReferences", () => {
  const references = [
    ref("Economic Links and Predictable Returns", { authors: ["Lauren Cohen", "Andrea Frazzini"], year: "2008" }),
    ref("Complicated Firms", { authors: ["Lauren Cohen", "Dong Lou"], year: "2012" }),
    ref("A Model of Investor Sentiment", { authors: ["Nicholas Barberis"], year: "1998", inLibrary: true }),
    ref("Müller-Lyer Illusion Revisited", { authors: ["Jörg Müller"], year: "1999" }),
    ref("   "),
  ];

  it("needs every query word to start a word of title, authors, or year", () => {
    expect(matchReferences("cohen lou", references, 5).map((r) => r.title)).toEqual(["Complicated Firms"]);
    expect(matchReferences("cohen", references, 5)).toHaveLength(2);
    expect(matchReferences("coh 2008", references, 5).map((r) => r.title)).toEqual(["Economic Links and Predictable Returns"]);
    expect(matchReferences("ohen", references, 5)).toEqual([]);
  });

  it("leaves out papers already in the library and untitled entries", () => {
    expect(matchReferences("barberis", references, 5)).toEqual([]);
    expect(matchReferences("investor sentiment", references, 5)).toEqual([]);
  });

  it("ignores accents, case, and one-letter words", () => {
    expect(matchReferences("MULLER lyer", references, 5)).toHaveLength(1);
    expect(matchReferences("a", references, 5)).toEqual([]);
    expect(matchReferences("", references, 5)).toEqual([]);
  });

  it("keeps the paper's order and stops at the limit", () => {
    expect(matchReferences("cohen", references, 1).map((r) => r.year)).toEqual(["2008"]);
  });
});

describe("referencePage", () => {
  it("prefers the DOI, then an http(s) URL, then arXiv, then a Scholar search", () => {
    expect(referencePage(ref("T", { doi: "https://doi.org/10.1/ABC", url: "https://x.org", arxiv: "2101.00001" })))
      .toBe("https://doi.org/10.1/ABC");
    expect(referencePage(ref("T", { url: "https://x.org/p", arxiv: "2101.00001" }))).toBe("https://x.org/p");
    expect(referencePage(ref("T", { url: "javascript:alert(1)", arxiv: "arXiv:2101.00001" }))).toBe("https://arxiv.org/abs/2101.00001");
    expect(referencePage(ref("Complicated Firms"))).toBe(scholarSearchURL("Complicated Firms"));
  });

  it("encodes the Scholar query", () => {
    expect(scholarSearchURL(" a & b ")).toBe("https://scholar.google.com/scholar?q=a%20%26%20b");
  });
});

describe("referenceMeta", () => {
  it("names the authors, the year, and the page the row opens", () => {
    expect(referenceMeta(ref("T", { authors: ["A", "B", "C", "D"], year: "2001", doi: "10.1/x" })))
      .toBe("A, B, C et al. · 2001 · Cited here · not in Zotero · open DOI page ↗");
    expect(referenceMeta(ref("T"))).toBe("Cited here · not in Zotero · open Google Scholar ↗");
  });
});
