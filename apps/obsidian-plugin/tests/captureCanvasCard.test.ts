import { describe, expect, it, vi } from "vitest";
import type { CanvasData } from "obsidian/canvas";
import {
  addCardToMap,
  estimateCardHeight,
  mergeSelectedCards,
  mergeTextCards,
  newNodeID,
  placeNewCard,
  readingOrder,
  type CanvasRuntime,
  type CanvasRuntimeNode,
} from "../src/capture/canvasCard";

const size = { width: 100, height: 50 };

describe("Add to the map placement", () => {
  it("centers on the view when nothing is selected and the spot is free", () => {
    expect(placeNewCard(size, { kind: "center", x: 0, y: 0 }, [])).toEqual({ x: -50, y: -25 });
  });

  it("goes left-aligned below the selection", () => {
    const rect = { x: 10, y: 0, width: 300, height: 80 };
    expect(placeNewCard(size, { kind: "below", rect }, [rect], 20)).toEqual({ x: 10, y: 100 });
  });

  it("moves down past every Card it would overlap, in a chain", () => {
    const selected = { x: 0, y: 0, width: 100, height: 50 };
    const obstacles = [
      selected,
      { x: 0, y: 70, width: 100, height: 50 },
      { x: 50, y: 140, width: 100, height: 200 },
      { x: 500, y: 0, width: 100, height: 1000 },
    ];
    expect(placeNewCard(size, { kind: "below", rect: selected }, obstacles, 20)).toEqual({ x: 0, y: 360 });
  });

  it("keeps the gap between Cards", () => {
    const obstacle = { x: 0, y: 0, width: 100, height: 50 };
    expect(placeNewCard(size, { kind: "center", x: 50, y: 85 }, [obstacle], 20)).toEqual({ x: 0, y: 70 });
  });
});

describe("Card size", () => {
  it("grows with wrapped and CJK text within bounds", () => {
    const short = estimateCardHeight("short");
    expect(short).toBe(60);
    expect(estimateCardHeight("中".repeat(200))).toBeGreaterThan(estimateCardHeight("a".repeat(200)));
    expect(estimateCardHeight("x\n".repeat(500))).toBe(600);
  });
});

describe("node ids", () => {
  it("avoids taken ids", () => {
    const values = [0, ...Array(15).fill(0), 0.5, ...Array(15).fill(0)];
    let index = 0;
    const id = newNodeID(new Set(["0000000000000000"]), () => values[index++]);
    expect(id).toBe("8000000000000000");
  });
});

function card(id: string, x: number, y: number, text: string, extra: Record<string, unknown> = {}) {
  return { id, type: "text" as const, x, y, width: 200, height: 60, text, ...extra };
}

describe("Merge Cards", () => {
  it("orders top to bottom, then left to right", () => {
    const ordered = readingOrder([card("c", 0, 100, ""), card("b", 300, 0, ""), card("a", 0, 0, "")]);
    expect(ordered.map((node) => node.id)).toEqual(["a", "b", "c"]);
  });

  it("joins texts into the topmost Card and moves its connections", () => {
    const data: CanvasData = {
      nodes: [
        card("b", 0, 200, "second", { width: 400 }),
        card("a", 0, 0, "first", { color: "3" }),
        card("x", 600, 0, "other"),
        { id: "g", type: "group", x: -50, y: -50, width: 1000, height: 1000 },
      ],
      edges: [
        { id: "e1", fromNode: "a", toNode: "b" },
        { id: "e2", fromNode: "b", toNode: "x", label: "cites" },
        { id: "e3", fromNode: "a", toNode: "x", label: "cites" },
        { id: "e4", fromNode: "x", toNode: "b" },
      ],
      extra: true,
    };
    const result = mergeTextCards(data, ["b", "a"]);
    expect(result.ok).toBe(true);
    if (!result.ok) { return; }
    expect(result.keptID).toBe("a");
    expect(result.merged).toBe(2);
    expect(result.data.extra).toBe(true);
    expect(result.data.nodes.map((node) => node.id)).toEqual(["a", "x", "g"]);
    expect(result.data.nodes[0]).toMatchObject({ text: "first\n\nsecond", x: 0, y: 0, width: 400, color: "3" });
    expect(result.data.edges).toEqual([
      { id: "e2", fromNode: "a", toNode: "x", label: "cites" },
      { id: "e4", fromNode: "x", toNode: "a" },
    ]);
  });

  it("refuses fewer than two or non-text Cards", () => {
    const data: CanvasData = {
      nodes: [card("a", 0, 0, "a"), { id: "f", type: "file", file: "x.md", x: 0, y: 100, width: 10, height: 10 }],
      edges: [],
    };
    expect(mergeTextCards(data, ["a"])).toEqual({ ok: false, reason: "too-few" });
    expect(mergeTextCards(data, ["a", "f"])).toEqual({ ok: false, reason: "not-text" });
  });
});

function runtimeNode(data: Record<string, unknown>): CanvasRuntimeNode {
  return { id: data.id as string, getData: (): Record<string, unknown> => data };
}

describe("runtime Canvas", () => {
  it("adds a Card below the selection through importData", () => {
    const selectedData = card("a", 0, 0, "a");
    const data: CanvasData = { nodes: [selectedData], edges: [] };
    const importData = vi.fn();
    const pushHistory = vi.fn();
    const requestSave = vi.fn();
    const canvas: CanvasRuntime = {
      selection: new Set([runtimeNode(selectedData), { getData: (): Record<string, unknown> => ({ id: "edge", fromNode: "a" }) }]),
      getData: () => data,
      importData,
      pushHistory,
      requestSave,
      getViewportBBox: () => ({ minX: -1000, minY: -1000, maxX: 1000, maxY: 1000 }),
    };
    expect(addCardToMap(canvas, "excerpt")).toBe("inserted");
    const added = importData.mock.calls[0][0].nodes[0];
    expect(added).toMatchObject({ type: "text", text: "excerpt", x: 0, y: 80, width: 360, height: 60 });
    expect(pushHistory).toHaveBeenCalledOnce();
    expect(requestSave).toHaveBeenCalledOnce();
  });

  it("centers in the viewport without a selection and pans to a Card pushed off screen", () => {
    const data: CanvasData = { nodes: [card("a", -200, -100, "a", { height: 400 })], edges: [] };
    const setData = vi.fn();
    const panIntoView = vi.fn();
    const canvas: CanvasRuntime = {
      selection: new Set(),
      getData: () => data,
      setData,
      panIntoView,
      getViewportBBox: () => ({ minX: -200, minY: -200, maxX: 200, maxY: 200 }),
    };
    expect(addCardToMap(canvas, "excerpt")).toBe("inserted");
    const added = setData.mock.calls[0][0].nodes[1];
    expect(added).toMatchObject({ x: -180, y: 320 });
    expect(panIntoView).toHaveBeenCalledWith({ minX: -180, minY: 320, maxX: 180, maxY: 380 });
  });

  it("reports a Canvas it cannot write", () => {
    expect(addCardToMap({}, "excerpt")).toBe("unsupported");
    expect(mergeSelectedCards({}).status).toBe("unsupported");
  });

  it("merges the selected Cards and selects the result", () => {
    const a = card("a", 0, 0, "first");
    const b = card("b", 0, 100, "second");
    const kept = {};
    const setData = vi.fn();
    const selectOnly = vi.fn();
    const canvas: CanvasRuntime = {
      selection: new Set([runtimeNode(b), runtimeNode(a)]),
      nodes: new Map([["a", kept]]),
      getData: () => ({ nodes: [a, b], edges: [] }),
      setData,
      selectOnly,
    };
    expect(mergeSelectedCards(canvas)).toEqual({ status: "merged", merged: 2 });
    expect(setData.mock.calls[0][0].nodes).toHaveLength(1);
    expect(selectOnly).toHaveBeenCalledWith(kept);
  });
});
