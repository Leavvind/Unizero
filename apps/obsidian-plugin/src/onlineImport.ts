/**
 * Host-free pieces of online `@` search and import (docs/UNICONNECTION.md §7):
 * where a new paper is filed, and how a found paper is described.
 */

import type { BridgeCollections, BridgeDiscoveredPaper, ImportDestination } from "./bridge";

export interface DestinationOption {
  /** Stable select value: `libraryID` or `libraryID/collectionKey`. */
  value: string;
  label: string;
  destination: ImportDestination;
}

export function destinationValue(destination: ImportDestination): string {
  return destination.collectionKey
    ? `${destination.libraryID}/${destination.collectionKey}`
    : String(destination.libraryID);
}

/**
 * Every editable place a paper can be filed: each library's root, then its
 * collections as `Library › Parent › Child`, sorted by that path.
 */
export function destinationOptions(listing: BridgeCollections): DestinationOption[] {
  const options: DestinationOption[] = [];
  for (const library of listing.libraries) {
    options.push({
      value: String(library.libraryID),
      label: library.name,
      destination: { libraryID: library.libraryID },
    });
    const inLibrary = listing.collections.filter((c) => c.libraryID === library.libraryID);
    const byKey = new Map(inLibrary.map((c) => [c.collectionKey, c]));
    const path = (key: string): string[] => {
      const names: string[] = [];
      const seen = new Set<string>();
      for (let current = byKey.get(key); current && !seen.has(current.collectionKey); current = current.parentKey ? byKey.get(current.parentKey) : undefined) {
        seen.add(current.collectionKey);
        names.unshift(current.name);
      }
      return names;
    };
    const rows = inLibrary
      .map((collection) => ({ collection, label: [library.name, ...path(collection.collectionKey)].join(" › ") }))
      .sort((a, b) => a.label.localeCompare(b.label));
    for (const { collection, label } of rows) {
      options.push({
        value: `${library.libraryID}/${collection.collectionKey}`,
        label,
        destination: { libraryID: library.libraryID, collectionKey: collection.collectionKey },
      });
    }
  }
  return options;
}

/**
 * The saved default destination while it still exists, else the first library
 * (Zotero lists My Library first). Undefined when Zotero lists no library.
 */
export function defaultDestination(
  saved: { importLibraryID: number | null; importCollectionKey: string },
  options: DestinationOption[],
): ImportDestination | undefined {
  if (saved.importLibraryID !== null) {
    const value = destinationValue({ libraryID: saved.importLibraryID, collectionKey: saved.importCollectionKey || undefined });
    const match = options.find((option) => option.value === value);
    if (match) { return match.destination; }
  }
  return options[0]?.destination;
}

/** Identifier summary for the confirmation dialog. */
export function identifierLine(paper: Pick<BridgeDiscoveredPaper, "doi" | "arxiv" | "semanticScholarPaperId">): string {
  return [
    paper.doi ? `DOI ${paper.doi}` : "",
    paper.arxiv ? `arXiv ${paper.arxiv}` : "",
    !paper.doi && !paper.arxiv && paper.semanticScholarPaperId ? `S2 ${paper.semanticScholarPaperId}` : "",
  ].filter(Boolean).join(" · ");
}

const SOURCE_LABELS: Record<BridgeDiscoveredPaper["source"], string> = {
  semanticscholar: "Semantic Scholar",
  openalex: "OpenAlex",
  zotero: "Zotero lookup",
};

/** Authors, year, venue, and where the result stands, on one line. */
export function discoveredMeta(paper: BridgeDiscoveredPaper): string {
  const authors = paper.authors.slice(0, 3).join(", ") + (paper.authors.length > 3 ? " et al." : "");
  const status = paper.inLibrary ? "In library" : paper.importable ? `Online · ${SOURCE_LABELS[paper.source]}` : "Online · no identifier";
  return [authors, paper.year, paper.venue, status].filter(Boolean).join(" · ");
}

/**
 * The label of the row that starts an online search for `query`. Mirrors how the
 * add-on's `GET /discover` reads it: a DOI, arXiv ID (new or old style), or
 * Semantic Scholar ID is looked up exactly; anything else is searched.
 */
export function onlineRowLabel(query: string): string {
  const text = query.trim();
  if (/^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)?10\.\d{4,9}\/\S+$/i.test(text)) { return `Look up DOI ${text}`; }
  if (/arxiv\.org\/(?:abs|pdf)\//i.test(text)
    || /^(?:arxiv[:\s]*)?(?:\d{4}\.\d{4,5}|[a-z][a-z-]*(?:\.[a-z]{2})?\/\d{7})(?:v\d+)?$/i.test(text)) {
    return `Look up arXiv ${text}`;
  }
  if (/semanticscholar\.org\/paper\/(?:[^/]+\/)?[a-f\d]{40}(?:[/?#]|$)/i.test(text)
    || /^(?:paperid\s*:\s*)?[a-f\d]{40}$/i.test(text)) {
    return `Look up Semantic Scholar ${text}`;
  }
  return `Search online for “${text}”`;
}
