import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile, writeFile } from "fs/promises";
import type { CanvasData, CanvasTextData } from "obsidian/canvas";
import type UnizeroPlugin from "../src/main";
import { BridgeError, type BridgeStagedHighlight } from "../src/bridge";
import { CanvasStagingSync } from "../src/capture/canvasStagingSync";
import { cardPaper, stagingEntry } from "../src/capture/stagingArea";

const notices = vi.hoisted(() => vi.fn());
vi.mock("obsidian", () => ({ Notice: class { constructor(message: string) { notices(message); } } }));
vi.mock("fs/promises", () => ({ readFile: vi.fn(), writeFile: vi.fn() }));

const PATH = "/Zotero/storage/CANVAS01/Paper X.canvas";
const X = { libraryID: 1, itemKey: "PAPERX01", title: "Paper X", authors: ["Ann Smith"], year: "2024" };
const A = { libraryID: 1, itemKey: "PAPERA01", title: "Paper A", authors: ["Bo Lee", "Cy Wu"], year: "2020" };

function request(target: typeof X, key: string, extra: Partial<BridgeStagedHighlight["annotation"]> = {}): BridgeStagedHighlight {
  return {
    id: `1/PAPERX01>1/${target.itemKey}#${key}`,
    createdAt: 1,
    source: X,
    target,
    annotation: { key, attachmentKey: "PDFKEY01", text: `Quote ${key}`, page: 4, pageLabel: "17",
      link: `zotero://open-pdf/library/items/PDFKEY01?page=4&annotation=${key}`, ...extra },
  };
}

function fixture(requests: BridgeStagedHighlight[], options: { path?: string; leaves?: unknown[] } = {}) {
  const bridge = {
    canvasStaging: vi.fn(async () => ({ requests, pending: requests.length })),
    ackCanvasStaging: vi.fn(async (ids: string[]) => ({ removed: ids.length, pending: 0 })),
    artifacts: vi.fn(async () => ({ libraryID: 1, itemKey: "PAPERX01", pdfs: [],
      artifacts: [{ key: "CANVAS01", title: "Canvas", kind: "canvas", ...("path" in options ? { path: options.path } : { path: PATH }) }] })),
  };
  const refreshPath = vi.fn(async () => undefined);
  const plugin = {
    bridge,
    externalIndex: { refreshPath },
    app: { workspace: { getLeavesOfType: vi.fn(() => options.leaves ?? []) } },
  } as unknown as UnizeroPlugin;
  return { bridge, plugin, refreshPath, sync: new CanvasStagingSync(plugin) };
}

const written = (): CanvasData => JSON.parse(vi.mocked(writeFile).mock.calls[0][1] as string);
const card = (data: CanvasData, itemKey: string) =>
  data.nodes.find((node) => node.type === "text" && cardPaper((node as CanvasTextData).text)?.itemKey === itemKey) as CanvasTextData;

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { window?: unknown }).window = globalThis;
  notices.mockReset();
  vi.mocked(readFile).mockReset();
  vi.mocked(writeFile).mockReset();
});
afterEach(() => { vi.useRealTimers(); });

describe("staged highlight requests", () => {
  it("become a Card heading like the @ completion and a page-labelled excerpt", () => {
    expect(stagingEntry(request(A, "N1", { comment: "Why" }))).toEqual({
      target: { libraryID: 1, itemKey: "PAPERA01" },
      heading: "[Lee & Wu, 2020](unizero://paper/1/PAPERA01)",
      annotationKey: "N1",
      excerpt: "“Quote N1” [p. 17](zotero://open-pdf/library/items/PDFKEY01?page=4&annotation=N1)\nWhy",
    });
    expect(stagingEntry(request(A, "N1", { pageLabel: undefined })).excerpt).toContain("[p. 4](");
  });
});

describe("taking staged highlights", () => {
  it("writes a closed Canvas on disk, keeping its other fields, then confirms", async () => {
    const f = fixture([request(A, "N1"), request(X, "N2")]);
    vi.mocked(readFile).mockResolvedValue('{"nodes":[],"edges":[],"extra":{"kept":true}}');
    await f.sync.pollNow();
    f.sync.stop();
    expect(f.bridge.artifacts).toHaveBeenCalledWith({ libraryID: 1, itemKey: "PAPERX01" });
    expect(vi.mocked(writeFile).mock.calls[0][0]).toBe(PATH);
    const data = written();
    expect((data as unknown as { extra: unknown }).extra).toEqual({ kept: true });
    expect(card(data, "PAPERX01").y).toBeLessThan(card(data, "PAPERA01").y);
    expect(f.bridge.ackCanvasStaging).toHaveBeenCalledWith(["1/PAPERX01>1/PAPERA01#N1", "1/PAPERX01>1/PAPERX01#N2"]);
    expect(f.refreshPath).toHaveBeenCalledWith(PATH);
    expect(notices).toHaveBeenCalledWith("UniZero: 2 highlights added to the Canvas of Smith, 2024.");
  });

  it("changes an open Canvas through its runtime and leaves the file to it", async () => {
    let data: CanvasData = { nodes: [], edges: [] };
    const canvas = {
      getData: vi.fn(() => data),
      setData: vi.fn((next: CanvasData) => { data = next; }),
      pushHistory: vi.fn(),
      requestSave: vi.fn(),
    };
    const leaf = { view: { file: { path: `file:${PATH}` }, canvas } };
    const f = fixture([request(A, "N1")], { leaves: [leaf] });
    await f.sync.pollNow();
    f.sync.stop();
    expect(canvas.setData).toHaveBeenCalledTimes(1);
    expect(card(data, "PAPERA01").text).toContain("“Quote N1”");
    expect(canvas.pushHistory).toHaveBeenCalled();
    expect(canvas.requestSave).toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
    expect(f.bridge.ackCanvasStaging).toHaveBeenCalledWith(["1/PAPERX01>1/PAPERA01#N1"]);
  });

  it("confirms a highlight its Card already holds without writing", async () => {
    const existing = {
      nodes: [{ id: "a", type: "text", x: 0, y: 0, width: 360, height: 80,
        text: "[Lee & Wu, 2020](unizero://paper/1/PAPERA01)\n“Quote N1” [p. 17](zotero://open-pdf/library/items/PDFKEY01?page=4&annotation=N1)" }],
      edges: [],
    };
    const f = fixture([request(A, "N1")]);
    vi.mocked(readFile).mockResolvedValue(JSON.stringify(existing));
    await f.sync.pollNow();
    f.sync.stop();
    expect(writeFile).not.toHaveBeenCalled();
    expect(f.bridge.ackCanvasStaging).toHaveBeenCalledWith(["1/PAPERX01>1/PAPERA01#N1"]);
    expect(notices).not.toHaveBeenCalled();
  });

  it("keeps requests waiting while the Canvas file is not on this computer, saying so once", async () => {
    const f = fixture([request(A, "N1")], { path: undefined });
    await f.sync.pollNow();
    await f.sync.pollNow();
    f.sync.stop();
    expect(f.bridge.ackCanvasStaging).not.toHaveBeenCalled();
    expect(notices).toHaveBeenCalledTimes(1);
    expect(notices.mock.calls[0][0]).toMatch(/wait until its file is on this computer/);
  });

  it("leaves a Canvas that changed during the write, and one still loading, to the next pass", async () => {
    const f = fixture([request(A, "N1")]);
    vi.mocked(readFile).mockResolvedValueOnce('{"nodes":[],"edges":[]}').mockResolvedValueOnce('{"nodes":[],"edges":[],"x":1}');
    await f.sync.pollNow();
    expect(writeFile).not.toHaveBeenCalled();
    expect(f.bridge.ackCanvasStaging).not.toHaveBeenCalled();

    const loading = fixture([request(A, "N1")], { leaves: [{ view: { file: { path: `file:${PATH}` } } }] });
    await loading.sync.pollNow();
    expect(readFile).toHaveBeenCalledTimes(2);
    expect(loading.bridge.ackCanvasStaging).not.toHaveBeenCalled();
    f.sync.stop();
    loading.sync.stop();
  });

  it("holds a paper it cannot write, so Zotero leaves its requests out and newer ones get through", async () => {
    const f = fixture([request(A, "N1")], { path: undefined });
    await f.sync.pollNow();
    expect(f.bridge.canvasStaging).toHaveBeenLastCalledWith(50, []);
    await f.sync.pollNow();
    expect(f.bridge.canvasStaging).toHaveBeenLastCalledWith(50, ["1/PAPERX01"]);
    // Asked for explicitly, the held paper is tried again.
    await f.sync.pollNow({ retryHeld: true });
    expect(f.bridge.canvasStaging).toHaveBeenLastCalledWith(50, []);
    // The hold ends on its own.
    vi.setSystemTime(Date.now() + 61000);
    await f.sync.pollNow();
    expect(f.bridge.canvasStaging).toHaveBeenLastCalledWith(50, []);
    f.sync.stop();
    expect(f.bridge.ackCanvasStaging).not.toHaveBeenCalled();
  });

  it("slows down while nothing is staged, and says when a pass is already running", async () => {
    const f = fixture([]);
    await f.sync.pollNow();
    await vi.advanceTimersByTimeAsync(4000);
    expect(f.bridge.canvasStaging).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(7999);
    expect(f.bridge.canvasStaging).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.bridge.canvasStaging).toHaveBeenCalledTimes(3);

    let release!: () => void;
    f.bridge.canvasStaging.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({ requests: [], pending: 0 }); }));
    const first = f.sync.pollNow();
    expect(await f.sync.pollNow()).toBe(false);
    release();
    expect(await first).toBe(true);
    f.sync.stop();
  });

  it("backs off quietly while Zotero is closed or too old", async () => {
    const f = fixture([]);
    f.bridge.canvasStaging.mockRejectedValue(new BridgeError(0, "Zotero is not reachable"));
    await f.sync.pollNow();
    expect(notices).not.toHaveBeenCalled();
    vi.advanceTimersByTime(14000);
    expect(f.bridge.canvasStaging).toHaveBeenCalledTimes(1);
    f.bridge.canvasStaging.mockRejectedValue(new BridgeError(404, "No endpoint found"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.bridge.canvasStaging).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60000);
    expect(f.bridge.canvasStaging).toHaveBeenCalledTimes(2);
    f.sync.stop();
    await vi.advanceTimersByTimeAsync(10 * 60000);
    expect(f.bridge.canvasStaging).toHaveBeenCalledTimes(2);
  });
});
