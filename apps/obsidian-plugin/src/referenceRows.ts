/**
 * Host-free pieces of `@`'s web rows (docs/UNICONNECTION.md §7): which of the current
 * paper's cached References a query names, and the page each row opens. UniZero
 * adds nothing to Zotero here; the user saves the paper from that page, e.g. with
 * the Zotero Connector, and links it with `@` once it is in the library.
 */

import type { BridgeRelatedPaper } from "./bridge";

/** Words shorter than this are too common in titles to narrow anything. */
const MIN_WORD = 2;

/** Lower case, without accents, as words: `Müller-Lyer (1889)` → `muller lyer 1889`. */
function words(text: string): string[] {
  return text.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= MIN_WORD);
}

/**
 * The References not in the library that every word of `query` starts a word of,
 * in title, authors, or year, in the paper's own order. An empty query names none.
 */
export function matchReferences(
  query: string,
  references: readonly BridgeRelatedPaper[],
  limit: number,
): BridgeRelatedPaper[] {
  const wanted = words(query);
  if (!wanted.length) { return []; }
  const found: BridgeRelatedPaper[] = [];
  for (const reference of references) {
    if (reference.inLibrary || !reference.title.trim()) { continue; }
    const own = words([reference.title, ...reference.authors, reference.year || ""].join(" "));
    if (wanted.every((word) => own.some((candidate) => candidate.startsWith(word)))) {
      found.push(reference);
      if (found.length >= limit) { break; }
    }
  }
  return found;
}

/** Google Scholar's results for `text`. */
export function scholarSearchURL(text: string): string {
  return `https://scholar.google.com/scholar?q=${encodeURIComponent(text.trim())}`;
}

/**
 * The page a Reference opens: its DOI, then its own http(s) URL, then arXiv; with
 * none of those, a Google Scholar search for its title.
 */
export function referencePage(reference: Pick<BridgeRelatedPaper, "title" | "doi" | "url" | "arxiv">): string {
  const doi = String(reference.doi || "").trim().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, "");
  if (doi) { return `https://doi.org/${doi}`; }
  const url = String(reference.url || "").trim();
  if (/^https?:\/\//i.test(url)) { return url; }
  const arxiv = String(reference.arxiv || "").trim().replace(/^arxiv[:\s]*/i, "");
  if (arxiv) { return `https://arxiv.org/abs/${arxiv}`; }
  return scholarSearchURL(reference.title);
}

/** Authors, year, and where the row leads, on one line. */
export function referenceMeta(reference: BridgeRelatedPaper): string {
  const authors = reference.authors.slice(0, 3).join(", ") + (reference.authors.length > 3 ? " et al." : "");
  const page = reference.doi ? "DOI page" : /^https?:\/\//i.test(reference.url || "") ? "web page"
    : reference.arxiv ? "arXiv page" : "Google Scholar";
  return [authors, reference.year, `Cited here · not in Zotero · open ${page} ↗`].filter(Boolean).join(" · ");
}
