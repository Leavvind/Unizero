import { describe, expect, it } from "vitest";
import {
  canvasEdges,
  fitCamera,
  ForceLayout,
  ghostPapers,
  ghostPlaces,
  layoutPairs,
  LINK_DISTANCE,
  linkedPapers,
  listHighlights,
  nodeRadius,
  parseCanvasDocument,
  ringPlaces,
  sortCanvasList,
  type CanvasListEntry,
  type CanvasRelations,
  type LayoutBody,
} from "../src/projects/projectCanvasModel";

// A's Raw / Canvas links B and C; both A and C cite D in their bibliographies; A's
// bibliography also cites B (covered by the link) and F (not on the canvas). E links
// G, which is not on the canvas either.
const relations = (selected?: string): CanvasRelations => ({
  nodes: new Set(["A", "B", "C", "D", "E"]),
  links: [
    { citing: "A", cited: "B" },
    { citing: "A", cited: "C" },
    { citing: "E", cited: "G" },
    { citing: "B", cited: "B" },
  ],
  bibliography: new Map([
    ["A", new Set(["B", "D", "F"])],
    ["C", new Set(["D"])],
    ["E", new Set(["H"])],
  ]),
  selected,
});

const shape = (edges: ReturnType<typeof canvasEdges>) =>
  edges.map((edge) => `${edge.from}${edge.mutual ? "<->" : "->"}${edge.to}:${edge.kind}${edge.focus ? "*" : ""}`).sort();

describe("canvasEdges", () => {
  it("draws every Raw / Canvas link between canvas papers when nothing is selected", () => {
    expect(shape(canvasEdges(relations()))).toEqual(["A->B:link", "A->C:link"]);
  });

  it("draws the selected paper's links solid and its other citations dashed", () => {
    expect(shape(canvasEdges(relations("A")))).toEqual(["A->B:link*", "A->C:link*", "A->D:bibliography*"]);
  });

  it("keeps the other links, unemphasised, while a paper is focused", () => {
    expect(shape(canvasEdges(relations("C")))).toEqual(["A->B:link", "A->C:link*", "C->D:bibliography*"]);
  });

  it("includes bibliography citations pointing at the selected paper", () => {
    expect(shape(canvasEdges(relations("D")))).toEqual(["A->B:link", "A->C:link", "A->D:bibliography*", "C->D:bibliography*"]);
  });

  it("folds both directions into one mutual edge", () => {
    const both = { ...relations("A"), links: [{ citing: "A", cited: "B" }, { citing: "B", cited: "A" }] };
    expect(shape(canvasEdges(both))).toEqual(["A->D:bibliography*", "A<->B:link*"]);
  });

  it("treats a selection off the canvas as no selection", () => {
    expect(shape(canvasEdges(relations("G")))).toEqual(["A->B:link", "A->C:link"]);
  });
});

describe("listHighlights", () => {
  it("marks what the selected paper cites that is not on the canvas yet", () => {
    expect([...listHighlights(relations("A"))]).toEqual([["F", "bibliography"]]);
    expect([...listHighlights(relations("E"))]).toEqual([["G", "link"], ["H", "bibliography"]]);
  });

  it("is empty with nothing selected", () => {
    expect(listHighlights(relations()).size).toBe(0);
  });
});

describe("layoutPairs", () => {
  it("springs every relation between canvas papers once, links stronger than citations", () => {
    expect(layoutPairs(relations()).map((pair) => `${pair.from}-${pair.to}:${pair.strength}`)).toEqual([
      "A-B:1", "A-C:1", "A-D:0.35", "C-D:0.35",
    ]);
  });

  it("grows a node with its relations, within bounds", () => {
    expect(nodeRadius(0)).toBeLessThan(nodeRadius(4));
    expect(nodeRadius(10_000)).toBe(14);
  });
});

describe("linkedPapers", () => {
  it("lists link partners in both directions, without the paper itself", () => {
    const links = relations().links;
    expect(linkedPapers("A", links)).toEqual(["B", "C"]);
    expect(linkedPapers("B", links)).toEqual(["A"]);
  });
});

describe("sortCanvasList", () => {
  const papers: CanvasListEntry[] = [
    { key: "1:A", credit: "", title: "东莞的森林" },
    { key: "1:B", credit: "Zhang (2019)", title: "Beta", year: "2019", dateAdded: 300, dateModified: 400 },
    { key: "1:C", credit: "Adams (2021)", title: "", year: "2021", dateAdded: 100, dateModified: 900 },
    { key: "1:D", credit: "Adams (2010)", title: "Alpha", year: "2010", dateAdded: 200 },
  ];
  const keys = (sort: Parameters<typeof sortCanvasList>[1], links = [] as { citing: string; cited: string }[]) =>
    sortCanvasList(papers, sort, (paper) => paper, links).map((paper) => paper.key);

  it("puts papers missing the sort field last", () => {
    expect(keys("author")).toEqual(["1:D", "1:C", "1:B", "1:A"]);
    expect(keys("title")).toEqual(["1:D", "1:B", "1:A", "1:C"]);
    expect(keys("year")).toEqual(["1:C", "1:B", "1:D", "1:A"]);
    expect(keys("added")).toEqual(["1:B", "1:D", "1:C", "1:A"]);
    expect(keys("modified")).toEqual(["1:C", "1:B", "1:D", "1:A"]);
  });

  it("orders by distinct Raw / Canvas partners in either direction", () => {
    const links = [
      { citing: "1:A", cited: "1:B" },
      { citing: "1:C", cited: "1:B" },
      { citing: "1:B", cited: "1:C" },
      { citing: "1:D", cited: "1:D" },
    ];
    expect(keys("linked", links)).toEqual(["1:B", "1:C", "1:A", "1:D"]);
  });

  it("leaves the input untouched", () => {
    const before = papers.map((paper) => paper.key);
    keys("year");
    expect(papers.map((paper) => paper.key)).toEqual(before);
  });
});

describe("parseCanvasDocument", () => {
  const valid = {
    schema: 1, id: "canvas_0123456789ab", name: " Thesis ", createdAt: 1, updatedAt: 2,
    camera: { x: 5, y: 6, scale: 99 },
    nodes: [
      { library: "library", itemKey: "ABCD1234", x: 1, y: 2 },
      { library: "groups/42", itemKey: "WXYZ", x: "bad", y: 3 },
      { library: "library", itemKey: "ABCD1234", x: 9, y: 9 },
      { library: "/etc", itemKey: "NOPE", x: 0, y: 0 },
      { library: "library", itemKey: "../x", x: 0, y: 0 },
    ],
  };

  it("keeps valid nodes once, in order, and clamps the camera", () => {
    const parsed = parseCanvasDocument(valid)!;
    expect(parsed.name).toBe("Thesis");
    expect(parsed.camera).toEqual({ x: 5, y: 6, scale: 4 });
    expect(parsed.nodes).toEqual([
      { library: "library", itemKey: "ABCD1234", x: 1, y: 2 },
      { library: "groups/42", itemKey: "WXYZ", x: 0, y: 3 },
    ]);
  });

  it("refuses another schema or an unsafe ID", () => {
    expect(parseCanvasDocument({ ...valid, schema: 2 })).toBeUndefined();
    expect(parseCanvasDocument({ ...valid, id: "../../x" })).toBeUndefined();
    expect(parseCanvasDocument(null)).toBeUndefined();
  });
});

describe("ghostPapers", () => {
  it("offers link partners off the canvas in both directions, with every canvas anchor", () => {
    const nodes = new Set(["A", "B"]);
    const links = [
      { citing: "A", cited: "K" },
      { citing: "B", cited: "K" },
      { citing: "J", cited: "A" },
      { citing: "A", cited: "B" },
      { citing: "X", cited: "Y" },
      { citing: "A", cited: "A" },
    ];
    expect(ghostPapers(nodes, links, new Set(), 10)).toEqual([
      { key: "J", anchors: ["A"] },
      { key: "K", anchors: ["A", "B"] },
    ]);
  });

  it("leaves out hidden and refused papers and stops at the limit", () => {
    const nodes = new Set(["A"]);
    const links = ["K", "L", "M", "N"].map((cited) => ({ citing: "A", cited }));
    expect(ghostPapers(nodes, links, new Set(["K"]), 10, (key) => key !== "M").map((each) => each.key)).toEqual(["L", "N"]);
    expect(ghostPapers(nodes, links, new Set(), 2).map((each) => each.key)).toEqual(["K", "L"]);
    expect(ghostPapers(new Set(), links, new Set(), 10)).toEqual([]);
  });
});

describe("geometry", () => {
  it("fans ghosts out beside their anchor, facing away from the middle", () => {
    const anchor = { x: 100, y: 0 };
    const places = ghostPlaces(anchor, { x: 0, y: 0 }, 3, 50);
    expect(places).toHaveLength(3);
    for (const place of places) {
      expect(place.x).toBeGreaterThan(anchor.x);
      expect(Math.hypot(place.x - anchor.x, place.y - anchor.y)).toBeCloseTo(50);
    }
    expect(places[1].y).toBeCloseTo(0);
    const crowded = ghostPlaces(anchor, anchor, 7, 50);
    expect(Math.hypot(crowded[6].x - anchor.x, crowded[6].y - anchor.y)).toBeGreaterThan(50);
  });

  it("places papers around a centre, apart from each other and from existing nodes", () => {
    const center = { x: 0, y: 0 };
    const spacing = 60;
    const places = ringPlaces(center, 8, [center], spacing);
    expect(places).toHaveLength(8);
    const all = [center, ...places];
    for (let i = 0; i < all.length; i += 1) {
      for (let j = i + 1; j < all.length; j += 1) {
        expect(Math.hypot(all[i].x - all[j].x, all[i].y - all[j].y)).toBeGreaterThanOrEqual(spacing);
      }
    }
  });

  it("fits every node inside the viewport", () => {
    const camera = fitCamera([{ x: 0, y: 0 }, { x: 1000, y: 500 }], 800, 600);
    expect(camera.scale).toBeGreaterThan(0);
    expect(0 * camera.scale + camera.x).toBeGreaterThanOrEqual(0);
    expect(1000 * camera.scale + camera.x).toBeLessThanOrEqual(800);
    expect(500 * camera.scale + camera.y).toBeLessThanOrEqual(600);
  });
});

describe("ForceLayout", () => {
  const body = (x: number, y: number): LayoutBody => ({ x, y, vx: 0, vy: 0 });
  const settle = (layout: ForceLayout) => {
    let ticks = 0;
    while (layout.tick()) { ticks += 1; }
    return ticks;
  };

  it("does nothing until reheated, then cools to a stop", () => {
    const layout = new ForceLayout([body(0, 0), body(10, 0)]);
    expect(layout.tick()).toBe(false);
    layout.reheat(1);
    const ticks = settle(layout);
    expect(ticks).toBeGreaterThan(10);
    expect(ticks).toBeLessThan(1000);
    expect(layout.running).toBe(false);
  });

  it("pulls linked papers toward the rest length and pushes unlinked ones apart", () => {
    const bodies = [body(-400, 0), body(400, 0), body(0, 3), body(0, -3)];
    const layout = new ForceLayout(bodies, [{ source: 0, target: 1, strength: 1 }]);
    layout.reheat(1);
    settle(layout);
    expect(Math.hypot(bodies[0].x - bodies[1].x, bodies[0].y - bodies[1].y)).toBeLessThan(800);
    expect(Math.hypot(bodies[2].x - bodies[3].x, bodies[2].y - bodies[3].y)).toBeGreaterThan(LINK_DISTANCE / 2);
    for (const each of bodies) {
      expect(Number.isFinite(each.x) && Number.isFinite(each.y)).toBe(true);
    }
  });

  it("parts bodies placed on the same spot and leaves a pinned body where it is", () => {
    const bodies = [body(0, 0), body(0, 0), { ...body(50, 50), pinned: true }];
    const layout = new ForceLayout(bodies, [{ source: 0, target: 2, strength: 1 }]);
    layout.reheat(1);
    settle(layout);
    expect(Math.hypot(bodies[0].x - bodies[1].x, bodies[0].y - bodies[1].y)).toBeGreaterThan(10);
    expect(bodies[2]).toMatchObject({ x: 50, y: 50 });
  });

  it("ignores springs to bodies it does not have", () => {
    const layout = new ForceLayout([body(0, 0)], [{ source: 0, target: 5, strength: 1 }, { source: 0, target: 0, strength: 1 }]);
    expect(layout.springs).toEqual([]);
  });
});
