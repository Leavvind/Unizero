import { beforeEach, describe, expect, it, vi } from "vitest";
import { requestUrl } from "obsidian";
import { UnizeroBridge, type BridgeDiscoveredPaper } from "../src/bridge";
import {
  defaultDestination,
  destinationOptions,
  discoveredMeta,
  identifierLine,
  onlineRowLabel,
} from "../src/onlineImport";

vi.mock("obsidian", () => ({ requestUrl: vi.fn() }));

const listing = {
  libraries: [
    { libraryID: 1, name: "My Library", type: "user" },
    { libraryID: 5, name: "Group", type: "group" },
  ],
  collections: [
    { libraryID: 1, collectionKey: "CHILD", name: "Child", parentKey: "PARENT" },
    { libraryID: 1, collectionKey: "PARENT", name: "Parent" },
    { libraryID: 5, collectionKey: "LOOPA", name: "Loop", parentKey: "LOOPB" },
    { libraryID: 5, collectionKey: "LOOPB", name: "Back", parentKey: "LOOPA" },
  ],
};

function respond(json: unknown, status = 200) {
  vi.mocked(requestUrl).mockImplementation(() => {
    const response = { status, headers: {}, text: JSON.stringify(json), json, arrayBuffer: new ArrayBuffer(0) };
    return Object.assign(Promise.resolve(response), {
      json: Promise.resolve(json), text: Promise.resolve(response.text), arrayBuffer: Promise.resolve(response.arrayBuffer),
    });
  });
}

beforeEach(() => { vi.clearAllMocks(); });

describe("import destinations", () => {
  it("lists each library root, then its collections by path", () => {
    expect(destinationOptions(listing).map((option) => [option.value, option.label])).toEqual([
      ["1", "My Library"],
      ["1/PARENT", "My Library › Parent"],
      ["1/CHILD", "My Library › Parent › Child"],
      ["5", "Group"],
      ["5/LOOPA", "Group › Back › Loop"],
      ["5/LOOPB", "Group › Loop › Back"],
    ]);
  });

  it("keeps the saved default only while Zotero still lists it", () => {
    const options = destinationOptions(listing);
    expect(defaultDestination({ importLibraryID: 1, importCollectionKey: "CHILD" }, options))
      .toEqual({ libraryID: 1, collectionKey: "CHILD" });
    expect(defaultDestination({ importLibraryID: 1, importCollectionKey: "GONE" }, options)).toEqual({ libraryID: 1 });
    expect(defaultDestination({ importLibraryID: null, importCollectionKey: "" }, options)).toEqual({ libraryID: 1 });
    expect(defaultDestination({ importLibraryID: null, importCollectionKey: "" }, [])).toBeUndefined();
  });
});

describe("found paper labels", () => {
  const paper: BridgeDiscoveredPaper = {
    title: "T", authors: ["A", "B", "C", "D"], year: "2020", venue: "V",
    doi: "10.1234/x", arxiv: "2001.00001", source: "openalex", importable: true, inLibrary: false,
  };

  it("says where each result stands", () => {
    expect(discoveredMeta(paper)).toBe("A, B, C et al. · 2020 · V · Online · OpenAlex");
    expect(discoveredMeta({ ...paper, inLibrary: true })).toBe("A, B, C et al. · 2020 · V · In library");
    expect(discoveredMeta({ ...paper, importable: false, authors: [] })).toBe("2020 · V · Online · no identifier");
  });

  it("shows the identifiers an import would use", () => {
    expect(identifierLine(paper)).toBe("DOI 10.1234/x · arXiv 2001.00001");
    expect(identifierLine({ semanticScholarPaperId: "abc" })).toBe("S2 abc");
  });

  it("names identifier lookups apart from text search", () => {
    expect(onlineRowLabel(" 10.1038/nature14539 ")).toBe("Look up DOI 10.1038/nature14539");
    expect(onlineRowLabel("arXiv:1706.03762")).toBe("Look up arXiv arXiv:1706.03762");
    expect(onlineRowLabel("deep learning")).toBe("Search online for “deep learning”");
  });

  it("labels every identifier form the add-on looks up exactly", () => {
    expect(onlineRowLabel("hep-th/9901001")).toBe("Look up arXiv hep-th/9901001");
    expect(onlineRowLabel("math.GT/0309136v2")).toBe("Look up arXiv math.GT/0309136v2");
    const sha = "649def34f8be52c8b66281af98ae884c09aef38b";
    expect(onlineRowLabel(sha)).toBe(`Look up Semantic Scholar ${sha}`);
    expect(onlineRowLabel(`https://www.semanticscholar.org/paper/Title/${sha}`)).toBe(`Look up Semantic Scholar https://www.semanticscholar.org/paper/Title/${sha}`);
    expect(onlineRowLabel("12345 deep nets")).toBe("Search online for “12345 deep nets”");
  });
});

describe("bridge client", () => {
  it("asks /discover with the target library", async () => {
    respond({ query: "q", kind: "text", items: [] });
    await new UnizeroBridge(() => "http://localhost:23119/").discover("deep learning", { libraryID: 5, limit: 10 });
    expect(requestUrl).toHaveBeenCalledWith(expect.objectContaining({
      url: "http://localhost:23119/unizero/v1/discover?q=deep%20learning&libraryID=5&limit=10",
      method: "GET",
    }));
  });

  it("posts identifiers and destination only", async () => {
    respond({ libraryID: 5, itemKey: "NEW1", title: "T", created: true }, 201);
    const paper = { title: "Ignored", authors: ["X"], doi: "10.1234/x", arxiv: undefined, semanticScholarPaperId: "abc" };
    const imported = await new UnizeroBridge(() => "http://localhost:23119")
      .importPaper(paper, { libraryID: 5, collectionKey: "COLL", besideItemKey: "PAPER" }, { attachments: false });
    expect(imported).toEqual({ libraryID: 5, itemKey: "NEW1", title: "T", created: true });
    const call = vi.mocked(requestUrl).mock.calls[0][0] as { url: string; method: string; body: string };
    expect(call.url).toBe("http://localhost:23119/unizero/v1/items");
    expect(call.method).toBe("POST");
    expect(JSON.parse(call.body)).toEqual({
      libraryID: 5, collectionKey: "COLL", doi: "10.1234/x", semanticScholarPaperId: "abc", attachments: false,
    });
  });

  it("files beside a paper when no collection is chosen", async () => {
    respond({ libraryID: 5, itemKey: "OLD1", title: "T", created: false });
    await new UnizeroBridge(() => "http://localhost:23119").importPaper({ arxiv: "2001.00001" }, { libraryID: 5, besideItemKey: "PAPER" });
    const call = vi.mocked(requestUrl).mock.calls[0][0] as { body: string };
    expect(JSON.parse(call.body)).toEqual({ libraryID: 5, besideItemKey: "PAPER", arxiv: "2001.00001" });
  });
});
