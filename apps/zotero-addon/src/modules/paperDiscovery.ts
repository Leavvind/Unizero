/**
 * Online paper discovery behind the bridge's `GET /discover` and `POST /items`
 * (docs/UNICONNECTION.md §7).
 *
 * Only an explicit request reaches a provider: the Obsidian `@` suggester calls
 * `/discover` when the user picks its "Search online" row, never per keystroke.
 * A typed DOI, arXiv ID, or Semantic Scholar ID is looked up exactly; free text
 * goes to Semantic Scholar's relevance search, with OpenAlex as the fallback
 * when S2 is throttled, unreachable, or finds nothing.
 *
 * Import accepts identifiers only. Metadata for a new item is resolved here,
 * by the add-on, so the bridge never writes caller-supplied bibliographic text.
 */

import type { TranslatedItem } from "../zotero/identifierTranslation";
import { normalizeArxivId } from "./itemIdentifiers";
import { bareDOI } from "./scholarlyHttp";
import type { SemanticScholarPaper } from "./semanticScholarApi";

export interface DiscoveryIdentifiers {
  doi?: string;
  arxiv?: string;
  semanticScholarPaperId?: string;
}

export type DiscoveryQuery =
  | { kind: "doi" | "arxiv" | "s2"; identifiers: DiscoveryIdentifiers }
  | { kind: "text"; text: string };

export type DiscoverySource = "semanticscholar" | "openalex" | "zotero";

export interface DiscoveredCandidate {
  title: string;
  authors: string[];
  year?: string;
  venue?: string;
  url?: string;
  abstract?: string;
  citationCount?: number;
  /** A Zotero item type for an item built from this record, when it is known. */
  type?: string;
  identifiers: DiscoveryIdentifiers;
  source: DiscoverySource;
}

export interface DiscoveryResult {
  kind: DiscoveryQuery["kind"];
  /** Which provider answered; absent when nothing was found. */
  source?: DiscoverySource;
  items: DiscoveredCandidate[];
}

/** A request the bridge must reject (400). */
export class DiscoveryRequestError extends Error {}

/** Every provider failed; distinct from "nothing found" (502). */
export class DiscoveryUnavailableError extends Error {}

export const DISCOVER_LIMIT_DEFAULT = 10;
export const DISCOVER_LIMIT_MAX = 20;
const QUERY_MAX_LENGTH = 300;

const DOI_PATTERN = /^10\.\d{4,9}\/\S+$/;
const ARXIV_NEW = /^\d{4}\.\d{4,5}(?:v\d+)?$/;
const ARXIV_OLD = /^[a-z][a-z-]*(?:\.[a-z]{2})?\/\d{7}(?:v\d+)?$/i;
const S2_SHA = /^[a-f\d]{40}$/i;
const ARXIV_DOI = /^10\.48550\/arxiv\.(.+)$/i;

/** A DOI with the punctuation a pasted sentence leaves behind removed, or undefined. */
export function normalizeDOI(value?: string): string | undefined {
  const doi = bareDOI(String(value || "")).replace(/[.,;:]+$/, "");
  return DOI_PATTERN.test(doi) ? doi : undefined;
}

/** An arXiv ID without version, or undefined when the value is not one. */
export function strictArxivId(value?: string): string | undefined {
  const raw = String(value || "").trim();
  if (!raw) { return; }
  const urlForm = /arxiv\.org\/(?:abs|pdf)\//i.test(raw);
  const bare = raw.replace(/^arxiv[:\s]*/i, "");
  if (!urlForm && !ARXIV_NEW.test(bare) && !ARXIV_OLD.test(bare)) { return; }
  const id = normalizeArxivId(raw);
  return id && (ARXIV_NEW.test(id) || ARXIV_OLD.test(id)) ? id : undefined;
}

function strictS2Id(value?: string): string | undefined {
  const raw = String(value || "").trim();
  const url = raw.match(/semanticscholar\.org\/paper\/(?:[^/]+\/)?([a-f\d]{40})(?:[/?#]|$)/i);
  const id = url?.[1] || raw.replace(/^paperid\s*:\s*/i, "");
  return S2_SHA.test(id) ? id.toLowerCase() : undefined;
}

/** Read what the user typed after `@`: an exact identifier, or search text. */
export function parseDiscoveryQuery(raw: unknown): DiscoveryQuery | undefined {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, QUERY_MAX_LENGTH);
  if (!text) { return; }
  const doi = normalizeDOI(text);
  if (doi) { return { kind: "doi", identifiers: withArxivDOI({ doi }) }; }
  const arxiv = strictArxivId(text);
  if (arxiv) { return { kind: "arxiv", identifiers: { arxiv } }; }
  const s2 = strictS2Id(text);
  if (s2) { return { kind: "s2", identifiers: { semanticScholarPaperId: s2 } }; }
  return { kind: "text", text };
}

/** arXiv's own DOIs (10.48550/arXiv.<id>) name the arXiv record too. */
function withArxivDOI(identifiers: DiscoveryIdentifiers): DiscoveryIdentifiers {
  const arxiv = identifiers.doi?.match(ARXIV_DOI)?.[1];
  return arxiv && !identifiers.arxiv
    ? { ...identifiers, arxiv: strictArxivId(arxiv) || identifiers.arxiv }
    : identifiers;
}

function cleanIdentifiers(identifiers: DiscoveryIdentifiers): DiscoveryIdentifiers {
  const clean: DiscoveryIdentifiers = {};
  const doi = normalizeDOI(identifiers.doi);
  const arxiv = strictArxivId(identifiers.arxiv);
  const s2 = strictS2Id(identifiers.semanticScholarPaperId);
  if (doi) { clean.doi = doi; }
  if (arxiv) { clean.arxiv = arxiv; }
  if (s2) { clean.semanticScholarPaperId = s2; }
  return withArxivDOI(clean);
}

/** Whether a record carries an identifier `POST /items` can import by. */
export function importable(identifiers: DiscoveryIdentifiers): boolean {
  return Boolean(identifiers.doi || identifiers.arxiv || identifiers.semanticScholarPaperId);
}

/** The S2 Graph API's own name for a paper with these identifiers. */
export function semanticScholarIdentifier(identifiers: DiscoveryIdentifiers): string | undefined {
  if (identifiers.semanticScholarPaperId) { return identifiers.semanticScholarPaperId; }
  if (identifiers.doi) { return `DOI:${identifiers.doi}`; }
  if (identifiers.arxiv) { return `ARXIV:${identifiers.arxiv}`; }
  return undefined;
}

/** Merge identifiers, keeping `primary`'s where both have one. */
function mergeIdentifiers(
  primary: DiscoveryIdentifiers,
  extra: DiscoveryIdentifiers,
): DiscoveryIdentifiers {
  return cleanIdentifiers({
    doi: primary.doi || extra.doi,
    arxiv: primary.arxiv || extra.arxiv,
    semanticScholarPaperId: primary.semanticScholarPaperId || extra.semanticScholarPaperId,
  });
}

function text(value: unknown): string | undefined {
  const out = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return out || undefined;
}

function year(value: unknown): string | undefined {
  return String(value ?? "").match(/\d{4}/)?.[0];
}

function itemTypeFor(identifiers: DiscoveryIdentifiers): string | undefined {
  return identifiers.arxiv && !identifiers.doi ? "preprint" : undefined;
}

export function candidateFromSemanticScholar(
  paper: SemanticScholarPaper | undefined,
): DiscoveredCandidate | undefined {
  const title = text(paper?.title);
  if (!paper || !title) { return; }
  const external = paper.externalIds || {};
  const identifiers = cleanIdentifiers({
    doi: external.DOI,
    arxiv: external.ArXiv,
    semanticScholarPaperId: paper.paperId,
  });
  const journal = paper.journal as { name?: unknown } | undefined;
  return {
    title,
    authors: (paper.authors || []).map((author) => text(author?.name)).filter(Boolean) as string[],
    year: year(paper.year),
    venue: text(paper.venue) || text(journal?.name),
    url: text(paper.url),
    abstract: text(paper.abstract),
    citationCount: typeof paper.citationCount === "number" ? paper.citationCount : undefined,
    type: itemTypeFor(identifiers),
    identifiers,
    source: "semanticscholar",
  };
}

export function candidateFromOpenAlex(work: any): DiscoveredCandidate | undefined {
  const title = text(work?.display_name) || text(work?.title);
  if (!work || !title) { return; }
  const identifiers = cleanIdentifiers({ doi: text(work.doi) });
  return {
    title,
    authors: (Array.isArray(work.authorships) ? work.authorships : [])
      .map((authorship: any) => text(authorship?.author?.display_name))
      .filter(Boolean),
    year: year(work.publication_year),
    venue: text(work.primary_location?.source?.display_name),
    url: identifiers.doi ? `https://doi.org/${identifiers.doi}` : text(work.id),
    citationCount: typeof work.cited_by_count === "number" ? work.cited_by_count : undefined,
    type: itemTypeFor(identifiers),
    identifiers,
    source: "openalex",
  };
}

const VENUE_FIELDS = [
  "publicationTitle", "proceedingsTitle", "bookTitle", "repository", "conferenceName",
  "websiteTitle", "university", "publisher",
];

/** The record Zotero's own identifier translator would save, as a candidate. */
export function candidateFromTranslated(
  item: TranslatedItem | undefined,
  queried: DiscoveryIdentifiers,
): DiscoveredCandidate | undefined {
  const title = text(item?.title);
  if (!item || !title) { return; }
  const authors = (item.creators || [])
    .filter((creator) => !creator.creatorType || creator.creatorType === "author")
    .map((creator) => text(creator.name) ||
      [creator.firstName, creator.lastName].map(text).filter(Boolean).join(" "))
    .filter(Boolean) as string[];
  const identifiers = mergeIdentifiers(queried, { doi: text(item.DOI) });
  return {
    title,
    authors,
    year: year(item.date),
    venue: VENUE_FIELDS.map((field) => text(item[field])).find(Boolean),
    url: text(item.url),
    abstract: text(item.abstractNote),
    type: text(item.itemType),
    identifiers,
    source: "zotero",
  };
}

/** A candidate as the library membership index reads one. */
export function candidateBaseInfo(candidate: DiscoveredCandidate): ItemBaseInfo {
  return {
    identifiers: {
      DOI: candidate.identifiers.doi,
      arXiv: candidate.identifiers.arxiv,
      paperID: candidate.identifiers.semanticScholarPaperId,
    },
    title: candidate.title,
    authors: [...candidate.authors],
    year: candidate.year,
  };
}

export interface ImportRequest {
  libraryID: number;
  collectionKey?: string;
  /** File the paper into this item's collections (when no `collectionKey` is given). */
  besideItemKey?: string;
  identifiers: DiscoveryIdentifiers;
  /** Whether translators may download the paper's open-access PDF (default true). */
  saveAttachments: boolean;
}

const IMPORT_FIELDS = new Set([
  "libraryID", "collectionKey", "besideItemKey", "doi", "arxiv", "semanticScholarPaperId", "attachments",
]);

/**
 * Validate a `POST /items` body. Unknown fields are refused rather than ignored,
 * so a client cannot believe it supplied a title or authors that were dropped.
 */
export function parseImportRequest(body: unknown): ImportRequest {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new DiscoveryRequestError("body must be a JSON object");
  }
  const record = body as Record<string, unknown>;
  const unknown = Object.keys(record).filter((key) => !IMPORT_FIELDS.has(key));
  if (unknown.length) {
    throw new DiscoveryRequestError(`unsupported field(s): ${unknown.join(", ")}`);
  }
  const libraryID = record.libraryID;
  if (typeof libraryID !== "number" || !Number.isInteger(libraryID) || libraryID <= 0) {
    throw new DiscoveryRequestError("libraryID must be a positive integer");
  }
  const key = (field: "collectionKey" | "besideItemKey"): string | undefined => {
    const value = record[field];
    if (value === undefined || value === null || value === "") { return; }
    if (typeof value !== "string" || !/^[A-Za-z0-9]+$/.test(value)) {
      throw new DiscoveryRequestError(`${field} contains unsupported characters`);
    }
    return value;
  };
  const collectionKey = key("collectionKey");
  const besideItemKey = key("besideItemKey");
  if (collectionKey && besideItemKey) {
    throw new DiscoveryRequestError("give collectionKey or besideItemKey, not both");
  }
  if (record.attachments !== undefined && typeof record.attachments !== "boolean") {
    throw new DiscoveryRequestError("attachments must be a boolean");
  }
  const identifiers: DiscoveryIdentifiers = {};
  for (const [field, normalize] of [
    ["doi", normalizeDOI],
    ["arxiv", strictArxivId],
    ["semanticScholarPaperId", strictS2Id],
  ] as const) {
    const value = record[field];
    if (value === undefined || value === null || value === "") { continue; }
    const clean = typeof value === "string" ? normalize(value) : undefined;
    if (!clean) { throw new DiscoveryRequestError(`${field} is not a valid identifier`); }
    identifiers[field] = clean;
  }
  if (!importable(identifiers)) {
    throw new DiscoveryRequestError("one of doi, arxiv, or semanticScholarPaperId is required");
  }
  return {
    libraryID,
    collectionKey,
    besideItemKey,
    identifiers: withArxivDOI(identifiers),
    saveAttachments: record.attachments !== false,
  };
}

/** The provider calls discovery makes; injected so the order can be tested. */
export interface DiscoveryProviders {
  /** S2 relevance search; throws when S2 cannot answer. */
  searchSemanticScholar(text: string, limit: number): Promise<SemanticScholarPaper[]>;
  /** Exact S2 lookup; undefined when S2 does not know it or cannot answer. */
  fetchSemanticScholar(identifier: string): Promise<SemanticScholarPaper | undefined>;
  /** OpenAlex search; throws when OpenAlex cannot answer. */
  searchOpenAlex(text: string, limit: number): Promise<unknown[]>;
  /** Zotero's translator record for a DOI or arXiv ID, without saving. */
  translate(identifiers: { DOI?: string; arXiv?: string }): Promise<TranslatedItem | undefined>;
}

/**
 * `lookup`, with each found value kept for `ttlMs`. A miss or failure is not
 * kept, so a throttled provider is asked again next time.
 */
export function rememberLookups<T>(
  lookup: (key: string) => Promise<T | undefined>,
  ttlMs: number,
  now: () => number = Date.now,
): (key: string) => Promise<T | undefined> {
  const known = new Map<string, { at: number; value: Promise<T | undefined> }>();
  return (key) => {
    const time = now();
    for (const [each, entry] of known) {
      if (time - entry.at > ttlMs) { known.delete(each); }
    }
    const hit = known.get(key);
    if (hit) { return hit.value; }
    const value = lookup(key);
    const entry = { at: time, value };
    known.set(key, entry);
    const forget = () => { if (known.get(key) === entry) { known.delete(key); } };
    value.then((found) => { if (found === undefined) { forget(); } }, forget);
    return value;
  };
}

function candidates(
  rows: unknown[],
  map: (row: any) => DiscoveredCandidate | undefined,
  limit: number,
): DiscoveredCandidate[] {
  const seen = new Set<string>();
  const out: DiscoveredCandidate[] = [];
  for (const row of rows) {
    const candidate = map(row);
    if (!candidate) { continue; }
    const key = candidate.identifiers.doi || candidate.identifiers.arxiv ||
      candidate.identifiers.semanticScholarPaperId;
    if (key) {
      if (seen.has(key.toLowerCase())) { continue; }
      seen.add(key.toLowerCase());
    }
    out.push(candidate);
    if (out.length >= limit) { break; }
  }
  return out;
}

/**
 * The exact record for identifiers: S2 first, then Zotero's translator for a DOI
 * or arXiv ID S2 does not know. Undefined when neither can name the paper.
 */
export async function lookupCandidate(
  identifiers: DiscoveryIdentifiers,
  providers: DiscoveryProviders,
): Promise<DiscoveredCandidate | undefined> {
  const id = semanticScholarIdentifier(identifiers);
  const s2 = id
    ? candidateFromSemanticScholar(await providers.fetchSemanticScholar(id).catch(() => undefined))
    : undefined;
  if (s2) { return { ...s2, identifiers: mergeIdentifiers(identifiers, s2.identifiers) }; }
  if (!identifiers.doi && !identifiers.arxiv) { return; }
  const translated = await providers.translate({ DOI: identifiers.doi, arXiv: identifiers.arxiv })
    .catch(() => undefined);
  return candidateFromTranslated(translated, identifiers);
}

export async function discoverPapers(
  query: DiscoveryQuery,
  limit: number,
  providers: DiscoveryProviders,
): Promise<DiscoveryResult> {
  // A missing, fractional, or non-positive limit takes the default.
  const max = Number.isInteger(limit) && limit > 0 ? Math.min(limit, DISCOVER_LIMIT_MAX) : DISCOVER_LIMIT_DEFAULT;
  if (query.kind !== "text") {
    const candidate = await lookupCandidate(query.identifiers, providers);
    return candidate
      ? { kind: query.kind, source: candidate.source, items: [candidate] }
      : { kind: query.kind, items: [] };
  }

  let s2Failed = false;
  try {
    const items = candidates(
      await providers.searchSemanticScholar(query.text, max),
      candidateFromSemanticScholar,
      max,
    );
    if (items.length) { return { kind: "text", source: "semanticscholar", items }; }
  } catch {
    s2Failed = true;
  }
  try {
    const items = candidates(await providers.searchOpenAlex(query.text, max), candidateFromOpenAlex, max);
    return items.length
      ? { kind: "text", source: "openalex", items }
      : { kind: "text", items: [] };
  } catch {
    if (s2Failed) {
      throw new DiscoveryUnavailableError("Semantic Scholar and OpenAlex are both unavailable; try again later");
    }
    return { kind: "text", items: [] };
  }
}
