/**
 * Rows of the picker behind the reader's `Link to` › `Another paper…` (docs/UNICONNECTION.md §8):
 * the paper itself first (its Key Card), then the library papers in its cached
 * References, then a search of its library. Pure, so the order and filtering are
 * testable without Zotero.
 */

export interface PickerPaper {
  libraryID: number;
  itemKey: string;
  title: string;
  authors: string[];
  year?: string;
}

export type PickerRow =
  | { kind: "heading"; text: string }
  | { kind: "note"; text: string }
  | { kind: "paper"; paper: PickerPaper; isKey: boolean; primary: string; secondary: string };

export type ReferenceState =
  | { status: "loading" }
  /** `loaded` is false when no References are cached for the paper. */
  | { status: "ready"; loaded: boolean; papers: PickerPaper[] };

export type SearchState =
  | { status: "idle" }
  | { status: "searching" }
  | { status: "ready"; papers: PickerPaper[] };

const samePaper = (a: PickerPaper, b: PickerPaper) => a.libraryID === b.libraryID && a.itemKey === b.itemKey;
const surname = (name: string) => name.trim().split(/\s+/).pop() || "";

/** `Smith et al., 2024`, as the Obsidian plugin labels a paper link; the title when there is no author. */
export function paperCredit(paper: PickerPaper): string {
  const authors = paper.authors.filter(Boolean);
  const lead = authors.length ? surname(authors[0]) : "";
  const credit = authors.length > 2 ? `${lead} et al.` : authors.length === 2 ? `${lead} & ${surname(authors[1])}` : lead;
  return [credit || paper.title || `${paper.libraryID}/${paper.itemKey}`, paper.year].filter(Boolean).join(", ");
}

function paperRow(paper: PickerPaper, isKey = false): PickerRow {
  return isKey
    ? { kind: "paper", paper, isKey, primary: "This paper (Key)", secondary: `${paperCredit(paper)} — ${paper.title || "Untitled"}` }
    : { kind: "paper", paper, isKey, primary: paper.title || "Untitled", secondary: paperCredit(paper) };
}

/** Every whitespace-separated word of `query` appears in the paper's title, authors, or year. */
export function matchesQuery(paper: PickerPaper, query: string): boolean {
  const haystack = `${paper.title} ${paper.authors.join(" ")} ${paper.year || ""}`.toLocaleLowerCase();
  return query.toLocaleLowerCase().split(/\s+/).filter(Boolean).every((word) => haystack.includes(word));
}

/** By first author's surname, then year, then title. */
export function sortPapers(papers: readonly PickerPaper[]): PickerPaper[] {
  const key = (paper: PickerPaper) => (paper.authors.length ? surname(paper.authors[0]) : paper.title).toLocaleLowerCase();
  return [...papers].sort((a, b) =>
    key(a).localeCompare(key(b)) || (a.year || "").localeCompare(b.year || "") || a.title.localeCompare(b.title));
}

export function pickerRows(
  thisPaper: PickerPaper,
  references: ReferenceState,
  query: string,
  search: SearchState,
): PickerRow[] {
  const rows: PickerRow[] = [paperRow(thisPaper, true)];
  const text = query.trim();

  rows.push({ kind: "heading", text: "References in this library" });
  const cited = references.status === "ready"
    ? sortPapers(references.papers.filter((paper) => !samePaper(paper, thisPaper)))
    : [];
  const shown = text ? cited.filter((paper) => matchesQuery(paper, text)) : cited;
  if (references.status === "loading") {
    rows.push({ kind: "note", text: "Reading cached References…" });
  } else if (!references.loaded) {
    rows.push({ kind: "note", text: "No References are cached for this paper; fetch them in Uniconnection to list them here." });
  } else if (!cited.length) {
    rows.push({ kind: "note", text: "None of its cached References is in this library." });
  } else if (!shown.length) {
    rows.push({ kind: "note", text: "No reference matches." });
  }
  rows.push(...shown.map((paper) => paperRow(paper)));

  if (!text) { return rows; }
  rows.push({ kind: "heading", text: "Search this library" });
  if (search.status !== "ready") {
    rows.push({ kind: "note", text: "Searching…" });
    return rows;
  }
  const listed = [thisPaper, ...shown];
  const hits = search.papers.filter((paper) => !listed.some((other) => samePaper(paper, other)));
  if (!hits.length) { rows.push({ kind: "note", text: "No other paper matches." }); }
  rows.push(...hits.map((paper) => paperRow(paper)));
  return rows;
}

/** The paper row `step` rows away from `from` (or the first one), skipping headings and notes. */
export function moveSelection(rows: readonly PickerRow[], from: number, step: 1 | -1): number {
  const papers = rows.map((row, index) => (row.kind === "paper" ? index : -1)).filter((index) => index >= 0);
  if (!papers.length) { return -1; }
  const position = papers.indexOf(from);
  if (position < 0) { return papers[0]; }
  return papers[Math.min(papers.length - 1, Math.max(0, position + step))];
}
