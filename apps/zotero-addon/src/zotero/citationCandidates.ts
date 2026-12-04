/**
 * The papers a highlight's own citations name (docs/UNICONNECTION.md §8), for the
 * reader's `Link to…` menu. Each paper gets a citation table when `Link to…` is first
 * chosen on its highlights: its cached References, and the library papers whose
 * creators carry a surname those References or the highlights cite, found by one
 * last-name search, never by reading the whole library. Later choices reuse it.
 *
 * Local only: the paper's References shard and the library, never a provider. Tables
 * live in memory; a change UniConnection hears of in a table's library (an item, or a
 * References cache) marks it stale, so the next choice reads it again. Everything here
 * is derived and dropped on shutdown.
 */

import { edgeIdentities } from "../modules/edgeIdentity";
import {
  detectCitations,
  resolveInTextCitation,
  surnameKey,
  surnameSearch,
  type InTextCitation,
  type LibraryCandidate,
  type ReferenceCandidate,
} from "../modules/inTextCitations";
import { readItemPaperIdentifiers } from "../modules/itemIdentifiers";
import { CACHE_KEY_REFERENCES, cacheMatchesItem, type ReferencesCache } from "../modules/literatureCache";
import { localStorage } from "../modules/localStorage";
import { uniConnection } from "../modules/uniConnection";
import { referencePage, type CitationResolution } from "../ui/linkMenuModel";
import type { PickerPaper } from "../ui/linkPickerModel";
import { libraryHit } from "./librarySearch";

/** Last names per search: each is one bound parameter of one SQL statement. */
const SEARCH_BATCH = 100;

type LibraryWork = LibraryCandidate<PickerPaper>;

interface CitationTable {
  references: ReferenceCandidate[];
  /** Surname key -> the last name the library was searched for. */
  searched: Map<string, string>;
  /** Found library papers by their first author's last surname word. */
  byFirst: Map<string, LibraryWork[]>;
  /** Found library papers by every identifier key they carry (`doi:…`, `arxiv:…`, `s2:…`). */
  byIdentity: Map<string, PickerPaper[]>;
  stale: boolean;
}

let generation = 0;
const tables = new Map<string, CitationTable>();
const pending = new Map<string, Promise<void>>();
let unsubscribe: (() => void) | undefined;

const paperKey = (item: Zotero.Item) => `${item.libraryID}:${item.key}`;
const samePaper = (a: PickerPaper, b: PickerPaper) => a.libraryID === b.libraryID && a.itemKey === b.itemKey;

/** Start marking tables stale on UniConnection's changes; paired with clearCitationCandidates. */
export function watchCitationCandidates(): void {
  if (unsubscribe) { return; }
  unsubscribe = uniConnection.onChange((libraryID) => {
    const prefix = `${libraryID}:`;
    for (const [key, table] of tables) {
      if (key.startsWith(prefix)) { table.stale = true; }
    }
  });
}

export function clearCitationCandidates(): void {
  unsubscribe?.();
  unsubscribe = undefined;
  generation += 1;
  tables.clear();
  pending.clear();
}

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

async function readReferences(item: Zotero.Item): Promise<ReferenceCandidate[]> {
  const record = await localStorage.readRecordDirect(item, CACHE_KEY_REFERENCES) as ReferencesCache | undefined;
  if (!record || !Array.isArray(record.references) || !cacheMatchesItem(record, item)) { return []; }
  return record.references.map((info) => {
    const page = referencePage(info?.identifiers, info?.url);
    return {
      title: String(info?.title || ""),
      authors: Array.isArray(info?.authors) ? info.authors.map(String) : [],
      ...(info?.year ? { year: String(info.year) } : {}),
      identities: edgeIdentities(info),
      ...(page ? { url: page } : {}),
    };
  });
}

/** Regular library items with a creator whose last name contains one of `terms`. */
async function itemsByLastName(libraryID: number, terms: readonly string[]): Promise<Zotero.Item[]> {
  const ids = new Set<number>();
  for (let offset = 0; offset < terms.length; offset += SEARCH_BATCH) {
    const search = new Zotero.Search({ libraryID });
    // zotero-types lacks the joinMode operators.
    search.addCondition("joinMode", "any" as Zotero.Search.Operator);
    for (const term of terms.slice(offset, offset + SEARCH_BATCH)) {
      search.addCondition("lastName", "contains", term);
    }
    for (const id of await search.search()) { ids.add(Number(id)); }
  }
  if (!ids.size) { return []; }
  const items = await Zotero.Items.getAsync([...ids]) as Zotero.Item[];
  return items.filter((item) => item?.isRegularItem() && !item.deleted);
}

function addSurname(searched: Map<string, string>, name: string | undefined): void {
  const found = name ? surnameSearch(name) : undefined;
  if (found && !searched.has(found.key)) { searched.set(found.key, found.term); }
}

function missingSurnames(table: CitationTable, citations: readonly InTextCitation[]): boolean {
  return citations.some((citation) => !table.searched.has(surnameKey(citation.first)));
}

async function buildTable(paper: Zotero.Item, citations: readonly InTextCitation[], gen: number): Promise<void> {
  const key = paperKey(paper);
  const previous = tables.get(key);
  const references = await readReferences(paper);
  // Surnames an earlier highlight asked for are kept: the table answers them too.
  const searched = new Map(previous?.searched || []);
  for (const reference of references) { addSurname(searched, reference.authors[0]); }
  for (const citation of citations) { addSurname(searched, citation.first); }
  const items = await itemsByLastName(paper.libraryID, [...new Set(searched.values())]);
  if (gen !== generation) { return; }

  const byFirst = new Map<string, LibraryWork[]>(), byIdentity = new Map<string, PickerPaper[]>();
  for (const item of items) {
    const hit = libraryHit(item);
    const found: PickerPaper = {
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
      if (!list) { byIdentity.set(identity, [found]); } else if (!list.some((known) => samePaper(known, found))) { list.push(found); }
    }
    const authors = creatorNames(item);
    if (authors.length && hit.year) {
      const first = surnameKey(authors[0]);
      byFirst.set(first, [...(byFirst.get(first) || []), { paper: found, title: hit.title, authors, year: hit.year, identities }]);
    }
  }
  tables.set(key, { references, searched, byFirst, byIdentity, stale: false });
}

/**
 * Make `paper`'s citation table current and searched for the surnames `texts` cite:
 * one shard read and one library search, unless the table already is. Shares a read
 * already running for the paper, and reads again if that one did not cover `texts`.
 */
export async function prepareCitationCandidates(paper: Zotero.Item, texts: readonly string[] = []): Promise<void> {
  const key = paperKey(paper);
  const citations = texts.flatMap((text) => detectCitations(text));
  const ready = () => {
    const table = tables.get(key);
    return Boolean(table && !table.stale && !missingSurnames(table, citations));
  };
  if (ready()) { return; }
  const running = pending.get(key);
  if (running) {
    await running;
    if (ready()) { return; }
  }
  const work = buildTable(paper, citations, generation).finally(() => {
    if (pending.get(key) === work) { pending.delete(key); }
  });
  pending.set(key, work);
  await work;
}

/**
 * The citations in `text` and the papers they name, from `paper`'s table; undefined
 * when the table is unread or has not searched a surname `text` cites.
 */
export function resolveCitations(paper: Zotero.Item, text: string): CitationResolution[] | undefined {
  const table = tables.get(paperKey(paper));
  const citations = detectCitations(text);
  if (!table || missingSurnames(table, citations)) { return undefined; }
  return citations.map((citation): CitationResolution => ({
    citation,
    ...resolveInTextCitation(
      citation,
      table.references,
      table.byIdentity,
      table.byFirst.get(surnameKey(citation.first)) || [],
      samePaper,
    ),
  }));
}
