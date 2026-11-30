import { describe, expect, it, vi } from "vitest";
import { edgeIdentities } from "../src/modules/edgeIdentity";
import { invalidateLibraryMembership, resolveLibraryMembership } from "../src/modules/literatureRelations";
import {
  candidateBaseInfo,
  candidateFromOpenAlex,
  candidateFromSemanticScholar,
  candidateFromTranslated,
  discoverPapers,
  DiscoveryRequestError,
  DiscoveryUnavailableError,
  type DiscoveryProviders,
  lookupCandidate,
  parseDiscoveryQuery,
  parseImportRequest,
  rememberLookups,
} from "../src/modules/paperDiscovery";

const S2_ID = "649def34f8be52c8b66281af98ae884c09aef38b";

function providers(overrides: Partial<DiscoveryProviders> = {}): DiscoveryProviders {
  return {
    searchSemanticScholar: vi.fn(async () => []),
    fetchSemanticScholar: vi.fn(async () => undefined),
    searchOpenAlex: vi.fn(async () => []),
    translate: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe("parseDiscoveryQuery", () => {
  it("reads DOIs in their pasted forms", () => {
    for (const raw of ["10.1038/nature14539", "doi:10.1038/nature14539", "https://doi.org/10.1038/nature14539."]) {
      expect(parseDiscoveryQuery(raw)).toEqual({ kind: "doi", identifiers: { doi: "10.1038/nature14539" } });
    }
  });

  it("names the arXiv record behind an arXiv DOI", () => {
    expect(parseDiscoveryQuery("10.48550/arXiv.1706.03762")).toEqual({
      kind: "doi", identifiers: { doi: "10.48550/arXiv.1706.03762", arxiv: "1706.03762" },
    });
  });

  it("reads arXiv IDs without their version", () => {
    for (const raw of ["1706.03762", "arXiv:1706.03762v5", "https://arxiv.org/abs/1706.03762v2"]) {
      expect(parseDiscoveryQuery(raw)).toEqual({ kind: "arxiv", identifiers: { arxiv: "1706.03762" } });
    }
    expect(parseDiscoveryQuery("hep-th/9901001")).toEqual({ kind: "arxiv", identifiers: { arxiv: "hep-th/9901001" } });
  });

  it("reads S2 paper IDs and URLs", () => {
    expect(parseDiscoveryQuery(`https://www.semanticscholar.org/paper/Attention/${S2_ID}`))
      .toEqual({ kind: "s2", identifiers: { semanticScholarPaperId: S2_ID } });
  });

  it("treats anything else as search text, collapsed and capped", () => {
    expect(parseDiscoveryQuery("  attention   is all\nyou need ")).toEqual({ kind: "text", text: "attention is all you need" });
    expect((parseDiscoveryQuery("x".repeat(500)) as { text: string }).text).toHaveLength(300);
    expect(parseDiscoveryQuery("   ")).toBeUndefined();
    expect(parseDiscoveryQuery(undefined)).toBeUndefined();
  });
});

describe("parseImportRequest", () => {
  it("accepts identifiers and destination only", () => {
    expect(parseImportRequest({ libraryID: 1, collectionKey: "ABCD1234", doi: "https://doi.org/10.1234/x" })).toEqual({
      libraryID: 1, collectionKey: "ABCD1234", besideItemKey: undefined, identifiers: { doi: "10.1234/x" }, saveAttachments: true,
    });
    expect(parseImportRequest({ libraryID: 2, arxiv: "arXiv:1706.03762v1", attachments: false, besideItemKey: "PAPER001" })).toEqual({
      libraryID: 2, collectionKey: undefined, besideItemKey: "PAPER001", identifiers: { arxiv: "1706.03762" }, saveAttachments: false,
    });
  });

  it("refuses caller-supplied metadata rather than ignoring it", () => {
    expect(() => parseImportRequest({ libraryID: 1, doi: "10.1234/x", title: "Mine" }))
      .toThrow(/unsupported field\(s\): title/);
  });

  it("refuses requests without a target or an identifier", () => {
    const cases: unknown[] = [
      null, [], "x", { doi: "10.1234/x" }, { libraryID: 0, doi: "10.1234/x" }, { libraryID: "1", doi: "10.1234/x" },
      { libraryID: 1 }, { libraryID: 1, doi: "not a doi" }, { libraryID: 1, semanticScholarPaperId: "abc" },
      { libraryID: 1, doi: "10.1234/x", collectionKey: "../x" },
      { libraryID: 1, doi: "10.1234/x", collectionKey: "ABCD1234", besideItemKey: "PAPER001" }, { libraryID: 1, doi: "10.1234/x", attachments: "no" },
    ];
    for (const body of cases) {
      expect(() => parseImportRequest(body)).toThrow(DiscoveryRequestError);
    }
  });
});

describe("candidate mappers", () => {
  it("maps an S2 record and keeps its identifiers", () => {
    expect(candidateFromSemanticScholar({
      paperId: S2_ID.toUpperCase(),
      title: " Attention Is All You Need ",
      year: 2017,
      authors: [{ name: "Ashish Vaswani" }, { name: "" }],
      externalIds: { DOI: "10.48550/arXiv.1706.03762", ArXiv: "1706.03762" },
      journal: { name: "NeurIPS" },
      citationCount: 100,
    })).toMatchObject({
      title: "Attention Is All You Need",
      authors: ["Ashish Vaswani"],
      year: "2017",
      venue: "NeurIPS",
      citationCount: 100,
      identifiers: { doi: "10.48550/arXiv.1706.03762", arxiv: "1706.03762", semanticScholarPaperId: S2_ID },
      source: "semanticscholar",
    });
    expect(candidateFromSemanticScholar({ paperId: S2_ID })).toBeUndefined();
  });

  it("maps an OpenAlex work, marking arXiv-only records as preprints", () => {
    expect(candidateFromOpenAlex({
      display_name: "A preprint",
      doi: "https://doi.org/10.48550/arxiv.2301.00001",
      authorships: [{ author: { display_name: "A. Author" } }],
      publication_year: 2023,
    })).toMatchObject({
      identifiers: { doi: "10.48550/arxiv.2301.00001", arxiv: "2301.00001" },
      authors: ["A. Author"],
      year: "2023",
      url: "https://doi.org/10.48550/arxiv.2301.00001",
    });
    expect(candidateFromOpenAlex({ display_name: "Only text" })).toMatchObject({ identifiers: {} });
  });

  it("maps a translator record, keeping the queried identifiers", () => {
    expect(candidateFromTranslated({
      itemType: "conferencePaper",
      title: "Paper",
      creators: [
        { creatorType: "author", firstName: "Ada", lastName: "Lovelace" },
        { creatorType: "editor", lastName: "Ed" },
        { name: "Org Team" },
      ],
      date: "2020-05-01",
      proceedingsTitle: "Proc",
      DOI: "10.1234/other",
    }, { doi: "10.1234/x" })).toMatchObject({
      type: "conferencePaper",
      authors: ["Ada Lovelace", "Org Team"],
      year: "2020",
      venue: "Proc",
      identifiers: { doi: "10.1234/x" },
      source: "zotero",
    });
  });
});

describe("discoverPapers", () => {
  it("looks an identifier up exactly, falling back to Zotero's translator", async () => {
    const p = providers({ translate: vi.fn(async () => ({ title: "From translator" })) });
    const result = await discoverPapers({ kind: "doi", identifiers: { doi: "10.1234/x" } }, 10, p);
    expect(p.fetchSemanticScholar).toHaveBeenCalledWith("DOI:10.1234/x");
    expect(p.translate).toHaveBeenCalledWith({ DOI: "10.1234/x", arXiv: undefined });
    expect(result).toMatchObject({ kind: "doi", source: "zotero", items: [{ title: "From translator" }] });
    expect(p.searchSemanticScholar).not.toHaveBeenCalled();
  });

  it("uses S2's record for an identifier when S2 has it", async () => {
    const p = providers({ fetchSemanticScholar: vi.fn(async () => ({ paperId: S2_ID, title: "S2 paper" })) });
    const result = await discoverPapers({ kind: "arxiv", identifiers: { arxiv: "1706.03762" } }, 10, p);
    expect(p.fetchSemanticScholar).toHaveBeenCalledWith("ARXIV:1706.03762");
    expect(result.items[0].identifiers).toEqual({ arxiv: "1706.03762", semanticScholarPaperId: S2_ID });
    expect(p.translate).not.toHaveBeenCalled();
  });

  it("does not translate an S2 ID it could not find", async () => {
    const p = providers();
    expect(await discoverPapers({ kind: "s2", identifiers: { semanticScholarPaperId: S2_ID } }, 10, p))
      .toEqual({ kind: "s2", items: [] });
    expect(p.translate).not.toHaveBeenCalled();
  });

  it("searches S2 first and drops duplicates and untitled rows", async () => {
    const p = providers({
      searchSemanticScholar: vi.fn(async () => [
        { title: "One", externalIds: { DOI: "10.1234/A" } },
        { title: "One again", externalIds: { DOI: "10.1234/a" } },
        { paperId: S2_ID },
        { title: "Two" },
      ]),
    });
    const result = await discoverPapers({ kind: "text", text: "q" }, 10, p);
    expect(result.source).toBe("semanticscholar");
    expect(result.items.map((item) => item.title)).toEqual(["One", "Two"]);
    expect(p.searchOpenAlex).not.toHaveBeenCalled();
  });

  it("falls back to OpenAlex when S2 fails or finds nothing", async () => {
    const work = { display_name: "OA", doi: "https://doi.org/10.1234/oa" };
    const failing = providers({
      searchSemanticScholar: vi.fn(async () => { throw new Error("429"); }),
      searchOpenAlex: vi.fn(async () => [work]),
    });
    expect(await discoverPapers({ kind: "text", text: "q" }, 3, failing))
      .toMatchObject({ source: "openalex", items: [{ title: "OA" }] });
    expect(failing.searchOpenAlex).toHaveBeenCalledWith("q", 3);

    const empty = providers({ searchOpenAlex: vi.fn(async () => [work]) });
    expect((await discoverPapers({ kind: "text", text: "q" }, 3, empty)).source).toBe("openalex");
  });

  it("reports an outage only when both providers fail", async () => {
    const down = providers({
      searchSemanticScholar: vi.fn(async () => { throw new Error("429"); }),
      searchOpenAlex: vi.fn(async () => { throw new Error("offline"); }),
    });
    await expect(discoverPapers({ kind: "text", text: "q" }, 3, down)).rejects.toBeInstanceOf(DiscoveryUnavailableError);

    const s2Empty = providers({ searchOpenAlex: vi.fn(async () => { throw new Error("offline"); }) });
    expect(await discoverPapers({ kind: "text", text: "q" }, 3, s2Empty)).toEqual({ kind: "text", items: [] });
  });

  it("clamps the limit", async () => {
    const p = providers();
    await discoverPapers({ kind: "text", text: "q" }, 500, p);
    expect(p.searchSemanticScholar).toHaveBeenCalledWith("q", 20);
    for (const limit of [Number.NaN, 0, -3, 2.5]) {
      await discoverPapers({ kind: "text", text: "q" }, limit, p);
      expect(p.searchSemanticScholar).toHaveBeenLastCalledWith("q", 10);
    }
  });

  it("treats a provider error during an exact lookup as not found", async () => {
    const p = providers({
      fetchSemanticScholar: vi.fn(async () => { throw new Error("down"); }),
      translate: vi.fn(async () => { throw new Error("no translator"); }),
    });
    expect(await lookupCandidate({ doi: "10.1234/x" }, p)).toBeUndefined();
  });
});

describe("library membership", () => {
  function libraryItem(id: number, fields: Record<string, string>) {
    return {
      id, key: `ITEM${id}`, libraryID: 9,
      isRegularItem: () => true,
      getField: (name: string) => fields[name] || "",
      getExtraField: () => "",
    };
  }

  it("names every identifier a record carries", () => {
    expect(edgeIdentities({
      identifiers: { DOI: "https://doi.org/10.1234/X", arXiv: "arXiv:1706.03762v2", paperID: "ABC" },
    } as ItemBaseInfo)).toEqual(["doi:10.1234/x", "arxiv:1706.03762", "s2:abc"]);
  });

  it("matches a candidate on any identifier, not only its first", async () => {
    const arxivOnly = libraryItem(1, { title: "Short", extra: "arXiv: 1706.03762" });
    (Zotero as any).Items.getAll = async () => [arxivOnly];
    invalidateLibraryMembership(9);
    const info = candidateBaseInfo({
      title: "Different title", authors: [], source: "semanticscholar",
      identifiers: { doi: "10.48550/arXiv.1706.03762", arxiv: "1706.03762" },
    });
    expect((await resolveLibraryMembership(9, [info])).get(info)).toBe(arxivOnly);
  });

  it("refuses a title match an identifier contradicts", async () => {
    const other = libraryItem(2, { title: "Attention Is All You Need", DOI: "10.9999/other" });
    (Zotero as any).Items.getAll = async () => [other];
    invalidateLibraryMembership(9);
    const info = candidateBaseInfo({
      title: "Attention is all you need", authors: [], source: "semanticscholar",
      identifiers: { doi: "10.1234/real" },
    });
    expect((await resolveLibraryMembership(9, [info])).get(info)).toBeUndefined();
  });

  it("asks an import's title match to agree on the year as well", async () => {
    const book = libraryItem(3, { title: "Deep Learning Foundations", date: "2016" });
    (Zotero as any).Items.getAll = async () => [book];
    invalidateLibraryMembership(9);
    const info = candidateBaseInfo({
      title: "Deep learning foundations", authors: [], year: "2015", source: "semanticscholar",
      identifiers: { doi: "10.1038/nature14539" },
    });
    expect((await resolveLibraryMembership(9, [info])).get(info)).toBe(book);
    expect((await resolveLibraryMembership(9, [info], { titleNeedsYear: true })).get(info)).toBeUndefined();
    const sameYear = { ...info, year: "2016" };
    expect((await resolveLibraryMembership(9, [sameYear], { titleNeedsYear: true })).get(sameYear)).toBe(book);
  });
});

describe("rememberLookups", () => {
  it("keeps found values for the TTL, never misses or failures", async () => {
    let now = 0;
    const lookup = vi.fn(async (key: string) => {
      if (key === "boom") { throw new Error("down"); }
      return key === "miss" ? undefined : key.toUpperCase();
    });
    const remembered = rememberLookups(lookup, 1000, () => now);
    expect(await remembered("a")).toBe("A");
    expect(await remembered("a")).toBe("A");
    expect(lookup).toHaveBeenCalledTimes(1);

    await remembered("miss"); await remembered("miss");
    await expect(remembered("boom")).rejects.toThrow("down");
    await expect(remembered("boom")).rejects.toThrow("down");
    expect(lookup).toHaveBeenCalledTimes(5);

    now = 1001;
    await remembered("a");
    expect(lookup).toHaveBeenCalledTimes(6);
  });
});
