/**
 * The papers a highlight's own citations name (docs/UNICONNECTION.md §8), for the
 * reader's `Link` menu. A context menu is built synchronously, so what the menu
 * needs is read ahead: when a reader opens, and again when the menu finds it
 * missing or stale. Local only: the paper's cached References and the library's
 * items, never a provider. Everything here is derived and dropped on shutdown.
 */

import { edgeIdentities } from "../modules/edgeIdentity";
import {
  detectCitations,
  resolveInTextCitation,
  surnameKey,
  type LibraryCandidate,
  type ReferenceCandidate,
} from "../modules/inTextCitations";
import { readItemPaperIdentifiers } from "../modules/itemIdentifiers";
import { CACHE_KEY_REFERENCES, cacheMatchesItem, type ReferencesCache } from "../modules/literatureCache";
import { localStorage } from "../modules/localStorage";
import { referencePage, type CitationResolution } from "../ui/linkMenuModel";
import type { PickerPaper } from "../ui/linkPickerModel";
import { libraryHit } from "./librarySearch";

/** Reads older than this are taken again the next time they are asked for. */
const FRESH_MS = 60_000;

type LibraryWork = LibraryCandidate<PickerPaper>;

interface LibraryContext {
  at: number;
  /** By the first author's last surname word. */
  byFirst: Map<string, LibraryWork[]>;
  /** By every identifier key a paper carries (`doi:…`, `arxiv:…`, `s2:…`). */
  byIdentity: Map<string, PickerPaper[]>;
}

interface PaperContext {
  at: number;
  references: ReferenceCandidate[];
}

let generation = 0;
const libraries = new Map<number, LibraryContext>();
const papers = new Map<string, PaperContext>();
const pendingLibraries = new Map<number, Promise<void>>();
const pendingPapers = new Map<string, Promise<void>>();

const paperKey = (item: Zotero.Item) => `${item.libraryID}:${item.key}`;
const samePaper = (a: PickerPaper, b: PickerPaper) => a.libraryID === b.libraryID && a.itemKey === b.itemKey;
const fresh = (context: { at: number } | undefined) => Boolean(context && Date.now() - context.at < FRESH_MS);

function creatorNames(item: Zotero.Item): string[] {
  const creators = item.getCreators();
  const authors = typeof Zotero?.CreatorTypes?.getName === "function"
    ? creators.filter((creator) =>
      creator.creatorTypeID === undefined || Zotero.CreatorTypes.getName(creator.creatorTypeID) === "author")
    : creators;
  return (authors.length ? authors : creators)
    .map((creator) => String(creator.lastName || creator.firstName || "").trim())
    .filter(Boolean);
}

function ensureLibrary(libraryID: number): Promise<void> {
  if (fresh(libraries.get(libraryID))) { return Promise.resolve(); }
  const running = pendingLibraries.get(libraryID);
  if (running) { return running; }
  const gen = generation;
  const work = (async () => {
    const items = (await Zotero.Items.getAll(libraryID, true, false)) as Zotero.Item[];
    if (gen !== generation) { return; }
    const byFirst = new Map<string, LibraryWork[]>(), byIdentity = new Map<string, PickerPaper[]>();
    for (const item of items) {
      if (!item.isRegularItem() || item.deleted) { continue; }
      const hit = libraryHit(item);
      const paper: PickerPaper = {
        libraryID: hit.libraryID,
        itemKey: hit.itemKey,
        title: hit.title,
        authors: hit.authors,
        ...(hit.year ? { year: hit.year } : {}),
      };
      const identifiers = readItemPaperIdentifiers(item);
      const identities = edgeIdentities({
        identifiers: { DOI: identifiers.doi, arXiv: identifiers.arxiv, paperID: identifiers.semanticScholarPaperId },
        title: "",
        authors: [],
      });
      for (const identity of identities) {
        const list = byIdentity.get(identity);
        if (list) {
          if (!list.some((known) => samePaper(known, paper))) { list.push(paper); }
        } else {
          byIdentity.set(identity, [paper]);
        }
      }
      const authors = creatorNames(item);
      if (authors.length && hit.year) {
        const key = surnameKey(authors[0]);
        byFirst.set(key, [...(byFirst.get(key) || []), { paper, title: hit.title, authors, year: hit.year, identities }]);
      }
    }
    libraries.set(libraryID, { at: Date.now(), byFirst, byIdentity });
  })().finally(() => {
    if (pendingLibraries.get(libraryID) === work) { pendingLibraries.delete(libraryID); }
  });
  pendingLibraries.set(libraryID, work);
  return work;
}

function ensureReferences(item: Zotero.Item): Promise<void> {
  const key = paperKey(item);
  if (fresh(papers.get(key))) { return Promise.resolve(); }
  const running = pendingPapers.get(key);
  if (running) { return running; }
  const gen = generation;
  const work = (async () => {
    const record = await localStorage.readRecordDirect(item, CACHE_KEY_REFERENCES) as ReferencesCache | undefined;
    if (gen !== generation) { return; }
    const usable = Boolean(record && Array.isArray(record.references) && cacheMatchesItem(record, item));
    const references: ReferenceCandidate[] = usable
      ? record!.references.map((info) => {
        const page = referencePage(info?.identifiers, info?.url);
        return {
          title: String(info?.title || ""),
          authors: Array.isArray(info?.authors) ? info.authors.map(String) : [],
          ...(info?.year ? { year: String(info.year) } : {}),
          identities: edgeIdentities(info),
          ...(page ? { url: page } : {}),
        };
      })
      : [];
    papers.set(key, { at: Date.now(), references });
  })().finally(() => {
    if (pendingPapers.get(key) === work) { pendingPapers.delete(key); }
  });
  pendingPapers.set(key, work);
  return work;
}

/** Read what the menu needs for `paper`'s highlights, unless it is fresh; one read at a time per library and paper. */
export async function prepareCitationCandidates(paper: Zotero.Item): Promise<void> {
  await Promise.all([ensureLibrary(paper.libraryID), ensureReferences(paper)]);
}

/**
 * The citations in `text` and the papers they name, from what was read ahead;
 * undefined when nothing has been read for this paper yet. A stale read still
 * answers (and the caller refreshes it for next time).
 */
export function resolveCitations(paper: Zotero.Item, text: string): CitationResolution[] | undefined {
  const library = libraries.get(paper.libraryID), context = papers.get(paperKey(paper));
  if (!library || !context) { return undefined; }
  return detectCitations(text).map((citation): CitationResolution => ({
    citation,
    ...resolveInTextCitation(
      citation,
      context.references,
      library.byIdentity,
      library.byFirst.get(surnameKey(citation.first)) || [],
      samePaper,
    ),
  }));
}

export function stale(paper: Zotero.Item): boolean {
  return !fresh(libraries.get(paper.libraryID)) || !fresh(papers.get(paperKey(paper)));
}

export function clearCitationCandidates(): void {
  generation += 1;
  libraries.clear();
  papers.clear();
  pendingLibraries.clear();
  pendingPapers.clear();
}
