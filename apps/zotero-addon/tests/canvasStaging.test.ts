import { describe, expect, it } from "vitest";
import { PDF_ANCHOR, parsePdfAnchor } from "@unizero/links";
import {
  annotationLink,
  MAX_STAGED,
  pageFromPosition,
  parseAckBody,
  parseSkipSources,
  parseStagedHighlight,
  stagedHighlightID,
  StagingError,
  StagingQueue,
  type StagedHighlight,
} from "../src/modules/canvasStaging";

const X = { libraryID: 1, itemKey: "PAPERX01", title: "Paper X", authors: ["Ann Smith"], year: "2024" };
const A = { libraryID: 1, itemKey: "PAPERA01", title: "Paper A", authors: ["Bo Lee", "Cy Wu"], year: "2020" };

function request(annotationKey: string, target = A, overrides: Partial<StagedHighlight["annotation"]> = {}): StagedHighlight {
  return {
    id: stagedHighlightID(X, target, annotationKey),
    createdAt: 100,
    source: X,
    target,
    annotation: {
      key: annotationKey,
      attachmentKey: "PDFKEY01",
      text: "A quoted passage.",
      link: annotationLink("library", "PDFKEY01", annotationKey, 3),
      page: 3,
      ...overrides,
    },
  };
}

describe("staged highlight requests", () => {
  it("links to the annotation the way Zotero does, so the quote is a PDF anchor", () => {
    const link = annotationLink("groups/42", "PDFKEY01", "ANNO0001", 17);
    expect(link).toBe("zotero://open-pdf/groups/42/items/PDFKEY01?page=17&annotation=ANNO0001");
    expect(PDF_ANCHOR.test(link)).toBe(true);
    expect(parsePdfAnchor(link)).toEqual({ groupID: 42, attachmentKey: "PDFKEY01", page: 17, annotationKey: "ANNO0001" });
    expect(annotationLink("library", "PDFKEY01", "ANNO0001")).toBe("zotero://open-pdf/library/items/PDFKEY01?annotation=ANNO0001");
  });

  it("reads the page from the annotation position", () => {
    expect(pageFromPosition('{"pageIndex":0,"rects":[]}')).toBe(1);
    expect(pageFromPosition({ pageIndex: 16 })).toBe(17);
    expect(pageFromPosition("not json")).toBeUndefined();
    expect(pageFromPosition({ pageIndex: -1 })).toBeUndefined();
  });

  it("round-trips a request and derives its id from source, target, and annotation", () => {
    const parsed = parseStagedHighlight(JSON.parse(JSON.stringify({ ...request("ANNO0001"), id: "forged" })));
    expect(parsed).toEqual(request("ANNO0001"));
    expect(parsed.id).toBe("1/PAPERX01>1/PAPERA01#ANNO0001");
  });

  it("refuses requests that do not name papers or a Zotero PDF link", () => {
    expect(() => parseStagedHighlight({ ...request("ANNO0001"), target: { libraryID: 0, itemKey: "A" } })).toThrow(StagingError);
    expect(() => parseStagedHighlight(request("ANNO0001", A, { link: "https://example.com" }))).toThrow(StagingError);
    expect(() => parseStagedHighlight(request("ANNO0001", A, { text: "" }))).toThrow(StagingError);
  });

  it("validates acknowledgement bodies", () => {
    expect(parseAckBody({ ids: ["a", "b"] })).toEqual(["a", "b"]);
    expect(() => parseAckBody({ ids: "a" })).toThrow(StagingError);
    expect(() => parseAckBody({ ids: [""] })).toThrow(StagingError);
    expect(() => parseAckBody(null)).toThrow(StagingError);
  });
});

describe("staging queue", () => {
  it("lists requests oldest first until they are acknowledged", () => {
    const queue = new StagingQueue();
    queue.add([request("ANNO0001"), request("ANNO0002")]);
    queue.add([request("ANNO0003", X)]);
    expect(queue.list().map((entry) => entry.annotation.key)).toEqual(["ANNO0001", "ANNO0002", "ANNO0003"]);
    expect(queue.list(1)).toHaveLength(1);
    expect(queue.ack(["1/PAPERX01>1/PAPERA01#ANNO0002", "unknown"])).toBe(1);
    expect(queue.list().map((entry) => entry.annotation.key)).toEqual(["ANNO0001", "ANNO0003"]);
    // Listing is not taking: nothing goes away without an acknowledgement.
    expect(queue.size).toBe(2);
  });

  it("replaces a request staged again and moves it to the end", () => {
    const queue = new StagingQueue();
    queue.add([request("ANNO0001"), request("ANNO0002")]);
    queue.add([request("ANNO0001", A, { comment: "Edited" })]);
    expect(queue.size).toBe(2);
    expect(queue.list().map((entry) => [entry.annotation.key, entry.annotation.comment])).toEqual([
      ["ANNO0002", undefined], ["ANNO0001", "Edited"],
    ]);
    // The same highlight for another paper is a separate request.
    queue.add([request("ANNO0001", X)]);
    expect(queue.size).toBe(3);
  });

  it("adds nothing once the queue is full", () => {
    const queue = new StagingQueue();
    queue.add(Array.from({ length: MAX_STAGED }, (_, index) => request(`ANNO${index}`)));
    expect(() => queue.add([request("EXTRA001"), request("ANNO0")])).toThrow(StagingError);
    expect(queue.size).toBe(MAX_STAGED);
    // Replacing a pending request still works.
    queue.add([request("ANNO0", A, { comment: "Again" })]);
    expect(queue.size).toBe(MAX_STAGED);
    // The same check, asked before anything else is done.
    expect(() => queue.assertRoom([stagedHighlightID(X, A, "EXTRA001")])).toThrow(StagingError);
    expect(() => queue.assertRoom([stagedHighlightID(X, A, "ANNO0")])).not.toThrow();
  });

  it("leaves out the source papers the plugin holds, so they never hide newer requests", () => {
    const Y = { ...X, itemKey: "PAPERY01" };
    const queue = new StagingQueue();
    const stuck = Array.from({ length: 3 }, (_, index) => request(`STUCK00${index}`));
    const fresh = { ...request("FRESH001"), source: Y, id: stagedHighlightID(Y, A, "FRESH001") };
    queue.add([...stuck, fresh]);
    expect(queue.list(2).map((entry) => entry.annotation.key)).toEqual(["STUCK000", "STUCK001"]);
    const skip = parseSkipSources("1/PAPERX01, bad, 0/ZERO, 1/PAPERX01");
    expect([...skip]).toEqual(["1/PAPERX01"]);
    expect(queue.list(2, skip).map((entry) => entry.annotation.key)).toEqual(["FRESH001"]);
    expect(parseSkipSources(undefined).size).toBe(0);
  });

  it("restores a saved queue, dropping entries that no longer parse", () => {
    const queue = new StagingQueue();
    queue.add([request("ANNO0001"), request("ANNO0002")]);
    const saved = JSON.parse(JSON.stringify(queue.toJSON()));
    saved.requests.splice(1, 0, { source: "broken" });
    const restored = new StagingQueue();
    restored.restore(saved);
    expect(restored.list()).toEqual(queue.list());
    restored.restore(null);
    expect(restored.size).toBe(0);
  });
});
