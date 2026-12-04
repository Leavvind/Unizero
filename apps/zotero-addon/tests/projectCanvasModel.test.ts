import { describe, expect, it } from "vitest";
import {
  canvasEdges,
  clampDrawerWidth,
  DRAWER_DEFAULT_WIDTH,
  DRAWER_MAX_WIDTH,
  DRAWER_MIN_WIDTH,
  fitCamera,
  freePlace,
  markLabel,
  parseCanvasDocument,
  relatedGroup,
  relatedList,
  relatedMarks,
  ringPlaces,
  sortCanvasList,
  STAGE_MIN_WIDTH,
  type CanvasListEntry,
  type CanvasRelations,
} from "../src/projects/projectCanvasModel";

// A's Raw / Canvas links B and C; both A and C cite D in their bibliographies; A's
// bibliography also cites B (covered by the link) and F (not on the canvas). E links
// G, which is not on the canvas either; G links A. E's and H's References cite A, which
// only A's citers (read for a selection) show; C's citing A is folded under A's link to C.
const relations = (selected?: string): CanvasRelations => ({
  nodes: new Set(["A", "B", "C", "D", "E"]),
  links: [
    { citing: "A", cited: "B" },
    { citing: "A", cited: "C" },
    { citing: "E", cited: "G" },
    { citing: "G", cited: "A" },
    { citing: "B", cited: "B" },
  ],
  bibliography: new Map([
    ["A", new Set(["B", "D", "F"])],
    ["C", new Set(["D"])],
    ["E", new Set(["H"])],
  ]),
  citedBy: new Map([["A", new Set(["H", "C", "E"])]]),
  selected,
});

const shape = (edges: ReturnType<typeof canvasEdges>) =>
  edges.map((edge) => `${edge.from}${edge.mutual ? "<->" : "->"}${edge.to}:${edge.kind}`).sort();

describe("canvasEdges", () => {
  it("draws nothing while no paper is focused", () => {
    expect(canvasEdges(relations())).toEqual([]);
  });

  it("draws only the focused paper's relations to other canvas papers, citing → cited", () => {
    // E → A from A's citers; C → A is folded under the link A → C; F, G and H are off the canvas.
    expect(shape(canvasEdges(relations("A")))).toEqual(["A->B:link", "A->C:link", "A->D:bibliography", "E->A:bibliography"]);
    expect(shape(canvasEdges(relations("D")))).toEqual(["A->D:bibliography", "C->D:bibliography"]);
  });

  it("lets a Raw / Canvas link outrank the same pair in References", () => {
    expect(shape(canvasEdges(relations("B")))).toEqual(["A->B:link"]);
  });

  it("folds both directions into one mutual edge", () => {
    const both = { ...relations("A"), links: [{ citing: "A", cited: "B" }, { citing: "B", cited: "A" }] };
    expect(shape(canvasEdges(both))).toContain("A<->B:link");
  });

  it("treats a focus off the canvas as none", () => {
    expect(canvasEdges(relations("G"))).toEqual([]);
  });
});

describe("related papers", () => {
  it("marks every relation of the focus, either way, never the focus itself", () => {
    const marks = relatedMarks("A", relations());
    expect(Object.fromEntries(marks)).toEqual({
      B: ["link-out", "cites"],
      C: ["link-out", "cited-by"],
      D: ["cites"],
      E: ["cited-by"],
      F: ["cites"],
      G: ["link-in"],
      H: ["cited-by"],
    });
    expect(marks.has("A")).toBe(false);
  });

  it("finds citers in other canvas papers' References too", () => {
    expect(Object.fromEntries(relatedMarks("D", relations()))).toEqual({ A: ["cited-by"], C: ["cited-by"] });
  });

  it("lists each paper off the canvas once, in its first group, and counts those on it", () => {
    const list = relatedList(relatedMarks("A", relations()), relations().nodes);
    expect(list.groups).toEqual({ link: ["G"], references: ["F"], citedBy: ["H"] });
    expect(list.present).toBe(4);
  });

  it("puts a link first, then References, then Cited by", () => {
    expect(relatedGroup(["link-in", "cites"])).toBe("link");
    expect(relatedGroup(["cites", "cited-by"])).toBe("references");
    expect(relatedGroup(["cited-by"])).toBe("citedBy");
  });

  it("labels marks as the list shows them", () => {
    expect(["link-out", "link-in", "cites", "cited-by"].map((mark) => markLabel(mark as never))).toEqual(["@→", "@←", "→", "←"]);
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

  it("keeps a palette colour and reads anything else as none", () => {
    const parsed = parseCanvasDocument({
      ...valid,
      nodes: [
        { library: "library", itemKey: "A", x: 0, y: 0, color: 3 },
        { library: "library", itemKey: "B", x: 0, y: 0, color: 9 },
        { library: "library", itemKey: "C", x: 0, y: 0, color: "2" },
        { library: "library", itemKey: "D", x: 0, y: 0, color: 0 },
      ],
    })!;
    expect(parsed.nodes.map((node) => node.color)).toEqual([3, undefined, undefined, undefined]);
    expect(Object.keys(parsed.nodes[1])).not.toContain("color");
  });

  it("refuses another schema or an unsafe ID", () => {
    expect(parseCanvasDocument({ ...valid, schema: 2 })).toBeUndefined();
    expect(parseCanvasDocument({ ...valid, id: "../../x" })).toBeUndefined();
    expect(parseCanvasDocument(null)).toBeUndefined();
  });
});

describe("placing papers", () => {
  it("takes the centre when it is free, else the nearest free spot", () => {
    expect(freePlace({ x: 10.4, y: -3.6 }, [{ x: 500, y: 500 }], 60)).toEqual({ x: 10, y: -4 });
    const beside = freePlace({ x: 0, y: 0 }, [{ x: 0, y: 0 }], 60);
    expect(Math.hypot(beside.x, beside.y)).toBeGreaterThanOrEqual(60);
    expect(Math.hypot(beside.x, beside.y)).toBeLessThan(120);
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

describe("clampDrawerWidth", () => {
  it("keeps the drawer within its bounds", () => {
    expect(clampDrawerWidth(500)).toBe(500);
    expect(clampDrawerWidth(10)).toBe(DRAWER_MIN_WIDTH);
    expect(clampDrawerWidth(5000)).toBe(DRAWER_MAX_WIDTH);
  });

  it("leaves the canvas its share of the room, but never goes below the minimum", () => {
    expect(clampDrawerWidth(800, 900)).toBe(900 - STAGE_MIN_WIDTH);
    expect(clampDrawerWidth(800, 300)).toBe(DRAWER_MIN_WIDTH);
  });

  it("reads a missing or broken preference as the default", () => {
    expect(clampDrawerWidth(undefined)).toBe(DRAWER_DEFAULT_WIDTH);
    expect(clampDrawerWidth("wide")).toBe(DRAWER_DEFAULT_WIDTH);
    expect(clampDrawerWidth(Number.NaN)).toBe(DRAWER_DEFAULT_WIDTH);
  });
});
