/**
 * The reader's `Link` entries (docs/UNICONNECTION.md §8), as data: the paper itself
 * (its Key Card), then the papers the highlight's own citations name. Pure, so what
 * the menu offers for a given text is testable without Zotero.
 */

import type { InTextCitation } from "../modules/inTextCitations";
import type { PickerPaper } from "./linkPickerModel";

/** What one citation in the highlight turned out to name. */
export interface CitationResolution {
  citation: InTextCitation;
  /** Library papers it names; more than one is an ambiguity the user settles. */
  inLibrary: PickerPaper[];
  /** A cached Reference it names that is not in the library, with a page to open. */
  outside?: { title: string; url?: string };
}

export type LinkMenuEntry =
  | { kind: "key"; label: string; paper: PickerPaper }
  | { kind: "paper"; label: string; paper: PickerPaper }
  | { kind: "all"; label: string; papers: PickerPaper[] }
  | { kind: "open"; label: string; url: string }
  | { kind: "note"; label: string }
  | { kind: "search"; label: string };

const TITLE_LENGTH = 60;

const samePaper = (a: PickerPaper, b: PickerPaper) => a.libraryID === b.libraryID && a.itemKey === b.itemKey;

function shortTitle(title: string): string {
  const text = title.trim() || "Untitled";
  return text.length > TITLE_LENGTH ? `${text.slice(0, TITLE_LENGTH - 1).trimEnd()}…` : text;
}

/**
 * The entries, in menu order. `resolutions` is undefined while the paper's
 * References and the library are still being read. `count` is how many highlights
 * the menu acts on. Citations that name nothing linkable or openable are left out,
 * to keep the reader's menu short.
 */
export function linkMenu(
  thisPaper: PickerPaper,
  resolutions: readonly CitationResolution[] | undefined,
  count = 1,
): LinkMenuEntry[] {
  const verb = count > 1 ? `Link ${count} highlights` : "Link";
  const entries: LinkMenuEntry[] = [{ kind: "key", label: `${verb} to this paper (Key)`, paper: thisPaper }];
  const search: LinkMenuEntry = { kind: "search", label: `${verb} to another paper…` };
  if (!resolutions) {
    return [...entries, { kind: "note", label: "Finding the papers this highlight cites…" }, search];
  }
  const listed: PickerPaper[] = [], unambiguous: PickerPaper[] = [], opens: LinkMenuEntry[] = [];
  let ambiguous = false;
  for (const { citation, inLibrary, outside } of resolutions) {
    const others = inLibrary.filter((paper) => !samePaper(paper, thisPaper));
    if (others.length > 1) { ambiguous = true; }
    for (const paper of others) {
      if (listed.some((known) => samePaper(known, paper))) { continue; }
      listed.push(paper);
      if (others.length === 1) { unambiguous.push(paper); }
      entries.push({ kind: "paper", label: `${verb} to ${citation.label} — ${shortTitle(paper.title)}`, paper });
    }
    if (!inLibrary.length && outside?.url) {
      opens.push({ kind: "open", label: `Open ${citation.label} ↗ (not in library)`, url: outside.url });
    }
  }
  if (!ambiguous && unambiguous.length > 1) {
    entries.push({ kind: "all", label: `${verb} to all ${unambiguous.length} cited papers`, papers: unambiguous });
  }
  return [...entries, ...opens, search];
}

/** A page for a Reference not in the library: its DOI first, then its own URL, arXiv, Semantic Scholar. */
export function referencePage(identifiers: { DOI?: string; arXiv?: string; paperID?: string } | undefined, url?: string): string | undefined {
  const doi = String(identifiers?.DOI || "").trim().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:)/i, "");
  if (doi) { return `https://doi.org/${doi}`; }
  if (url && /^https?:\/\//i.test(url.trim())) { return url.trim(); }
  const arxiv = String(identifiers?.arXiv || "").trim().replace(/^arxiv[:\s]*/i, "");
  if (arxiv) { return `https://arxiv.org/abs/${arxiv}`; }
  const s2 = String(identifiers?.paperID || "").trim();
  if (s2) { return `https://www.semanticscholar.org/paper/${encodeURIComponent(s2)}`; }
  return undefined;
}
