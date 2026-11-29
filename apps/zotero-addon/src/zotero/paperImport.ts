/**
 * Zotero side of online `@` discovery: the live provider calls, and the one
 * import path `POST /items` runs (docs/UNICONNECTION.md §7).
 *
 * Import only ever creates a regular item in the requested library and
 * collection; it never edits or removes one. A paper already in the library is
 * returned as it is, so a repeated request is harmless.
 */

import { invalidateLibraryMembership, resolveLibraryMembership } from "../modules/literatureRelations";
import {
  candidateBaseInfo,
  type DiscoveredCandidate,
  type DiscoveryProviders,
  type ImportRequest,
  lookupCandidate,
} from "../modules/paperDiscovery";
import { getJSONResult, MAILTO } from "../modules/scholarlyHttp";
import {
  fetchSemanticScholarPaper,
  searchSemanticScholarPapersStrict,
} from "../modules/semanticScholarApi";
import { lookupByIdentifier, saveByIdentifier } from "./identifierTranslation";
import { libraryEditable } from "./libraryScope";
import { createDiscoveredPaper, paperDestinationFromItem } from "./literatureItemAdapter";

const S2_FIELDS = [
  "title", "year", "authors", "externalIds", "url", "venue", "journal", "citationCount", "abstract",
];

export const discoveryProviders: DiscoveryProviders = {
  searchSemanticScholar: (text, limit) => searchSemanticScholarPapersStrict(text, limit, S2_FIELDS),
  fetchSemanticScholar: (identifier) => fetchSemanticScholarPaper(identifier, S2_FIELDS),
  async searchOpenAlex(text, limit) {
    const result = await getJSONResult(
      `https://api.openalex.org/works?search=${encodeURIComponent(text)}` +
        `&per-page=${limit}&mailto=${encodeURIComponent(MAILTO)}`,
      { tag: "openalex-discover" },
    );
    if (result.status !== 200) { throw new Error(`OpenAlex HTTP ${result.status || "unreachable"}`); }
    return Array.isArray(result.body?.results) ? result.body.results : [];
  },
  translate: (identifiers) => lookupByIdentifier(identifiers),
};

/** An import the bridge refuses, with the HTTP status to answer. */
export class ImportTargetError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export interface ImportOutcome {
  item: Zotero.Item;
  created: boolean;
}

/** One import per library and paper at a time, so a double click cannot make two items. */
const inFlight = new Map<string, Promise<ImportOutcome>>();

function inFlightKey(request: ImportRequest): string {
  const { doi, arxiv, semanticScholarPaperId } = request.identifiers;
  return `${request.libraryID}:${(doi || arxiv || semanticScholarPaperId || "").toLowerCase()}`;
}

async function existingItem(
  libraryID: number,
  info: ItemBaseInfo,
): Promise<Zotero.Item | undefined> {
  return (await resolveLibraryMembership(libraryID, [info])).get(info);
}

/** The collections a new item is filed in: the named one, the neighbour's, or none. */
function destinationCollections(request: ImportRequest): number[] {
  if (request.collectionKey) {
    const collection = Zotero.Collections.getByLibraryAndKey(
      request.libraryID, request.collectionKey,
    ) as Zotero.Collection | false;
    if (!collection || (collection as any).deleted) {
      throw new ImportTargetError(404, `no collection ${request.libraryID}/${request.collectionKey}`);
    }
    return [collection.id];
  }
  if (request.besideItemKey) {
    const neighbour = Zotero.Items.getByLibraryAndKey(
      request.libraryID, request.besideItemKey,
    ) as Zotero.Item | false;
    if (!neighbour || neighbour.deleted || !neighbour.isRegularItem()) {
      throw new ImportTargetError(404, `no item ${request.libraryID}/${request.besideItemKey}`);
    }
    return paperDestinationFromItem(neighbour).collectionIDs;
  }
  return [];
}

async function runImport(request: ImportRequest): Promise<ImportOutcome> {
  const { libraryID, identifiers } = request;
  if (!Zotero.Libraries.get(libraryID)) {
    throw new ImportTargetError(404, `no library ${libraryID}`);
  }
  if (!libraryEditable(libraryID)) {
    throw new ImportTargetError(403, "this Zotero library is read-only");
  }
  const collectionIDs = destinationCollections(request);

  // The membership index is memoised for a few seconds; the duplicate check that
  // decides whether to create must see a paper the user added just now.
  invalidateLibraryMembership(libraryID);
  const byIdentifiers = await existingItem(libraryID, candidateBaseInfo({
    title: "", authors: [], identifiers, source: "zotero",
  }));
  if (byIdentifiers) { return { item: byIdentifiers, created: false }; }

  const candidate: DiscoveredCandidate | undefined = await lookupCandidate(identifiers, discoveryProviders);
  if (candidate) {
    // The resolved record may carry identifiers (or a title) the request did not.
    const existing = await existingItem(libraryID, candidateBaseInfo(candidate));
    if (existing) { return { item: existing, created: false }; }
  }

  const destination = { libraryID, collectionIDs };
  const ids = candidate?.identifiers || identifiers;
  let item: Zotero.Item | undefined;
  if (candidate) {
    item = await createDiscoveredPaper(destination, {
      identifiers: { DOI: ids.doi, arXiv: ids.arxiv },
      semanticScholarPaperId: ids.semanticScholarPaperId,
      title: candidate.title,
      authors: candidate.authors,
      year: candidate.year,
      type: candidate.type,
      url: candidate.url,
      abstract: candidate.abstract,
    }, { saveAttachments: request.saveAttachments });
  } else if (ids.doi || ids.arxiv) {
    // No provider record to fall back on: only Zotero's translator may create it,
    // never an untitled placeholder.
    item = await saveByIdentifier({ DOI: ids.doi, arXiv: ids.arxiv }, {
      libraryID,
      collections: destination.collectionIDs,
      saveAttachments: request.saveAttachments,
    }).catch(() => undefined);
  }
  if (!item) {
    throw new ImportTargetError(502, "no provider could resolve this paper; nothing was created");
  }
  invalidateLibraryMembership(libraryID);
  return { item, created: true };
}

export function importDiscoveredPaper(request: ImportRequest): Promise<ImportOutcome> {
  const key = inFlightKey(request);
  const pending = inFlight.get(key);
  if (pending) { return pending; }
  const run = runImport(request).finally(() => inFlight.delete(key));
  inFlight.set(key, run);
  return run;
}
