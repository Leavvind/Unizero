/**
 * Wire shapes for the localhost bridge.
 *
 * These types are the contract an external editor reads. They are deliberately
 * flatter and smaller than the internal `LiteratureSnapshot`: a consumer outside
 * this process must not have to understand per-source breakdowns, provider
 * pagination state, or the catalog's retention vocabulary in order to render a
 * paper. Adding a field is compatible; renaming or removing one is not, and the
 * `api` number in the ping payload is what a consumer checks before trusting any
 * of it.
 */

import {
  readItemPaperIdentifiers,
} from "../modules/itemIdentifiers";
import type { LiteratureCandidate, LiteratureSnapshot } from "../modules/literatureRelations";
import { type DiscoveredCandidate, type DiscoverySource, importable } from "../modules/paperDiscovery";
import type { ExcerptGroup } from "../modules/uniConnection";
import type { ExcerptRecord } from "../zotero/excerptNoteFormat";
import {
  attachmentSummary,
  literatureItemsInScope,
  literaturePaperMetadata,
  markdownAttachment,
  pdfAttachment,
  rawAttachment,
  rawBackupAttachment,
} from "../zotero/literatureCollectionAdapter";
import { artifactKind, artifactSource, type ArtifactKind } from "../zotero/artifactIdentity";
import { canvasAttachment } from "../zotero/canvasAdapter";
import { libraryScope } from "../zotero/libraryScope";
import { attachmentDocumentType, safeAttachmentFilename } from "../zotero/linkSources";
import { readMarkdownLink } from "../zotero/markdownLinkRegistry";

/**
 * Incremented only when an existing field changes meaning or disappears.
 * 2: the Raw note links gave way to the Raw Markdown attachment.
 */
export const BRIDGE_API_VERSION = 2;

export interface BridgePaperLinks {
  /** Always present: selects the item in Zotero's own window. */
  zoteroSelect: string;
  /** Present when the item has a PDF attachment. */
  zoteroPdf?: string;
  /** The user-editable Obsidian URL recorded at conversion time, when set. */
  markdown?: string;
  /** True when a Markdown attachment exists even though no URL was recorded. */
  hasMarkdownAttachment: boolean;
  /** Present when the paper has a Raw attachment: selects it in Zotero. */
  raw?: string;
  /**
   * With `raw`, when its file is on this machine: the absolute path of the Raw
   * Markdown, which the consumer opens with the system's Markdown application.
   */
  rawPath?: string;
  /** Present when the paper has a Raw Backup (the latest conversion): selects it. */
  rawBackup?: string;
  /** With `rawBackup`, when its file is on this machine: its absolute path. */
  rawBackupPath?: string;
  /** Present when the paper has a Canvas attachment: selects it in Zotero. */
  canvas?: string;
  /**
   * With `canvas`, when its file is on this machine: the absolute path of the
   * `.canvas`, which the consumer opens with the system's handler.
   */
  canvasPath?: string;
}

/** Answer to `POST /canvas`: the paper's Canvas, created empty when it had none. */
export interface BridgeCanvas {
  libraryID: number;
  itemKey: string;
  created: boolean;
  /** Selects the Canvas attachment in Zotero. */
  canvas: string;
  /** Absent when the attachment's file is not on this machine. */
  canvasPath?: string;
}

/** One PDF attachment of a paper, the source a conversion reads. */
export interface BridgePdf {
  key: string;
  title: string;
  /** The PDF `links.zoteroPdf` opens; the others are supplements. */
  main: boolean;
  /** Absent when the file is not on this machine. */
  path?: string;
}

/** One linkable Markdown attachment, including the user's untagged files. */
export interface BridgeMarkdown {
  key: string;
  title: string;
  purpose: "raw" | "user";
  /** The Raw opened by a Markdown link without an explicit attachment. */
  main: boolean;
  /** Absent when the file is not on this machine. */
  path?: string;
}

/** One UniZero-generated attachment, told apart by its `unizero:<kind>` tag. */
export interface BridgeArtifact {
  kind: ArtifactKind;
  key: string;
  title: string;
  contentType: string;
  /** Key of the PDF it was generated from; absent when its record is unreadable. */
  source?: string;
  /** Absent when the file is not on this machine. */
  path?: string;
}

/**
 * Answer to `GET /artifacts`: PDFs, linkable Markdown and generated attachments,
 * so a reader can choose the Raw, tables digest, or References of one PDF without
 * knowing how UniZero tags or records them.
 */
export interface BridgeArtifacts {
  libraryID: number;
  itemKey: string;
  pdfs: BridgePdf[];
  markdowns: BridgeMarkdown[];
  artifacts: BridgeArtifact[];
}

export interface BridgePaper {
  citekey: string;
  citekeyPinned: boolean;
  /** True when more than one library item derives this key. */
  ambiguous: boolean;
  libraryID: number;
  itemKey: string;
  title: string;
  authors: string[];
  year?: string;
  itemType: string;
  venue?: string;
  abstract?: string;
  doi?: string;
  arxiv?: string;
  semanticScholarPaperId?: string;
  citationCount?: number;
  links: BridgePaperLinks;
}

export interface BridgeRelatedPaper {
  title: string;
  authors: string[];
  year?: string;
  doi?: string;
  arxiv?: string;
  url?: string;
  venue?: string;
  citationCount?: number;
  isInfluential?: boolean;
  /** Catalog identity, once a snapshot has observed this result. */
  paperID?: string;
  inLibrary: boolean;
  /** Set when `inLibrary` — with `itemKey`, the durable address for notes. */
  libraryID?: number;
  /** Set when `inLibrary`, so the consumer can link straight into Zotero. */
  itemKey?: string;
  /** Convenience alias when the library item has one; not the note address. */
  citekey?: string;
}

/** One `GET /discover` result: a paper found online, perhaps already in the library. */
export interface BridgeDiscoveredPaper {
  title: string;
  authors: string[];
  year?: string;
  venue?: string;
  url?: string;
  doi?: string;
  arxiv?: string;
  semanticScholarPaperId?: string;
  citationCount?: number;
  /** Which provider supplied the record. */
  source: DiscoverySource;
  /** Whether `POST /items` can import it: it carries a DOI, arXiv ID, or S2 ID. */
  importable: boolean;
  /** Checked only in the request's `libraryID`; false when none was given. */
  inLibrary: boolean;
  /** Set when `inLibrary`, with `itemKey`, the durable address for notes. */
  libraryID?: number;
  itemKey?: string;
}

export interface BridgeDiscovery {
  query: string;
  /** How the query was read: an exact identifier, or search text. */
  kind: "doi" | "arxiv" | "s2" | "text";
  source?: DiscoverySource;
  items: BridgeDiscoveredPaper[];
}

/** The `POST /items` answer: the created item, or the one already in the library. */
export interface BridgeImportedPaper {
  libraryID: number;
  itemKey: string;
  title: string;
  created: boolean;
}

export function bridgeDiscoveredPaper(
  candidate: DiscoveredCandidate,
  item: Zotero.Item | undefined,
): BridgeDiscoveredPaper {
  return {
    title: candidate.title,
    authors: candidate.authors,
    year: candidate.year,
    venue: candidate.venue,
    url: candidate.url,
    doi: candidate.identifiers.doi,
    arxiv: candidate.identifiers.arxiv,
    semanticScholarPaperId: candidate.identifiers.semanticScholarPaperId,
    citationCount: candidate.citationCount,
    source: candidate.source,
    importable: importable(candidate.identifiers),
    inLibrary: Boolean(item),
    libraryID: item ? item.libraryID : undefined,
    itemKey: item ? String(item.key) : undefined,
  };
}

export interface BridgeRelations {
  libraryID: number;
  itemKey: string;
  /** Convenience alias for display; notes address the item by libraryID/itemKey. */
  citekey: string;
  kind: "references" | "citations" | "relation";
  /**
   * False when nothing is cached for this paper and no fetch was requested.
   * The consumer shows a prompt rather than a "no results" list — opening a note
   * is not an instruction to call the providers.
   */
  loaded: boolean;
  source: string;
  total: number;
  count: number;
  hasMore: boolean;
  items: BridgeRelatedPaper[];
  /**
   * The user's own quoted passages (capability `excerpts`), independent of the
   * provider cache, so present even when `loaded` is false. For `references`, one
   * group per paper this one quotes; for `citations`, one group per library paper
   * quoting this one. Absent for `relation` and from older add-ons.
   */
  excerpts?: BridgeExcerptGroup[];
}

export interface BridgeExcerpt {
  annotationKey: string;
  /** The PDF attachment holding the annotation. */
  attachmentKey?: string;
  pageLabel?: string;
  /** Snapshot of the quoted text; still present after the annotation is deleted. */
  text: string;
  /** `zotero://open-pdf/…?page=…&annotation=…`, when the PDF is known. */
  open?: string;
}

export interface BridgeExcerptGroup {
  libraryID: number;
  itemKey: string;
  /** False when that paper is no longer a live item; its passages are still listed. */
  inLibrary: boolean;
  title: string;
  authors: string[];
  year?: string;
  citekey?: string;
  excerpts: BridgeExcerpt[];
}

function stringField(item: Zotero.Item, field: string): string {
  try {
    return String(item.getField(field as Parameters<Zotero.Item["getField"]>[0]) || "");
  } catch {
    // Zotero throws for a field this item type does not define. An absent field
    // and an empty one are the same thing to a reader.
    return "";
  }
}

function yearOf(item: Zotero.Item): string | undefined {
  return stringField(item, "date").match(/\b(?:1[5-9]|20|21)\d{2}\b/)?.[0];
}

function venueOf(item: Zotero.Item): string | undefined {
  return stringField(item, "publicationTitle") ||
    stringField(item, "proceedingsTitle") ||
    stringField(item, "bookTitle") ||
    stringField(item, "repository") ||
    undefined;
}

function creatorNames(item: Zotero.Item): string[] {
  return item.getCreators()
    .map((creator) => [creator.firstName, creator.lastName]
      .map((part) => String(part || "").trim())
      .filter(Boolean)
      .join(" "))
    .filter(Boolean);
}

export async function bridgePaperFromItem(
  item: Zotero.Item,
  citekey: string,
  options: { pinned: boolean; ambiguous: boolean },
): Promise<BridgePaper> {
  const scope = libraryScope(item.libraryID);
  const pdf = pdfAttachment(item);
  const raw = rawAttachment(item);
  const rawPath = raw
    ? await raw.getFilePathAsync().catch(() => undefined) || undefined
    : undefined;
  const rawBackup = rawBackupAttachment(item);
  const canvas = canvasAttachment(item);
  const markdownLink = await readMarkdownLink(item).catch(() => undefined);
  const identifiers = readItemPaperIdentifiers(item);

  return {
    citekey,
    citekeyPinned: options.pinned,
    ambiguous: options.ambiguous,
    libraryID: item.libraryID,
    itemKey: String(item.key),
    title: stringField(item, "title"),
    authors: creatorNames(item),
    year: yearOf(item),
    itemType: Zotero.ItemTypes.getName(item.itemTypeID),
    venue: venueOf(item),
    abstract: stringField(item, "abstractNote") || undefined,
    doi: identifiers.doi,
    arxiv: identifiers.arxiv,
    semanticScholarPaperId: identifiers.semanticScholarPaperId,
    citationCount: identifiers.citations,
    links: {
      zoteroSelect: `zotero://select/${scope}/items/${item.key}`,
      zoteroPdf: pdf ? `zotero://open-pdf/${scope}/items/${pdf.key}` : undefined,
      markdown: markdownLink?.url,
      hasMarkdownAttachment: Boolean(markdownAttachment(item)),
      raw: raw ? `zotero://select/${scope}/items/${raw.key}` : undefined,
      rawPath,
      rawBackup: rawBackup ? attachmentSelectLink(rawBackup) : undefined,
      rawBackupPath: rawBackup ? await attachmentFilePath(rawBackup) : undefined,
      canvas: canvas ? attachmentSelectLink(canvas) : undefined,
      canvasPath: canvas ? await attachmentFilePath(canvas) : undefined,
    },
  };
}

function attachmentSelectLink(attachment: Zotero.Item): string {
  return `zotero://select/${libraryScope(attachment.libraryID)}/items/${attachment.key}`;
}

async function attachmentFilePath(attachment: Zotero.Item): Promise<string | undefined> {
  return await attachment.getFilePathAsync().catch(() => undefined) || undefined;
}

export async function bridgeArtifacts(item: Zotero.Item): Promise<BridgeArtifacts> {
  const main = pdfAttachment(item);
  const mainRaw = rawAttachment(item);
  const pdfs: BridgePdf[] = [];
  const markdowns: BridgeMarkdown[] = [];
  const artifacts: BridgeArtifact[] = [];
  for (const id of item.getAttachments()) {
    const attachment = Zotero.Items.get(id) as Zotero.Item | false;
    if (!attachment || attachment.deleted) { continue; }
    const title = stringField(attachment, "title");
    if (attachment.attachmentContentType === "application/pdf") {
      pdfs.push({
        key: String(attachment.key),
        title,
        main: attachment.key === main?.key,
        path: await attachmentFilePath(attachment),
      });
      continue;
    }
    // Use the same eligibility and parent/library checks as /link-target.
    const document = attachmentDocumentType(item, attachment);
    const kind = artifactKind(attachment);
    const path = document?.format === "md" || kind ? await attachmentFilePath(attachment) : undefined;
    if (document?.format === "md") {
      const available = path && await IOUtils.exists(path).catch(() => false);
      markdowns.push({ key: String(attachment.key), title: title || safeAttachmentFilename(attachment),
        purpose: document.purpose === "raw" ? "raw" : "user",
        main: attachment.key === mainRaw?.key, path: available ? path : undefined });
    }
    if (!kind) { continue; }
    artifacts.push({
      kind,
      key: String(attachment.key),
      title,
      contentType: attachment.attachmentContentType || "",
      source: artifactSource(attachment),
      path,
    });
  }
  return { libraryID: item.libraryID, itemKey: String(item.key), pdfs, markdowns, artifacts };
}

export async function bridgeCanvas(
  item: Zotero.Item,
  attachment: Zotero.Item,
  created: boolean,
): Promise<BridgeCanvas> {
  return {
    libraryID: item.libraryID,
    itemKey: String(item.key),
    created,
    canvas: attachmentSelectLink(attachment),
    canvasPath: await attachmentFilePath(attachment),
  };
}

function relatedFromCandidate(
  candidate: LiteratureCandidate,
  citekeyOf: (libraryID: number, itemID: number) => string | undefined,
): BridgeRelatedPaper {
  const identifiers = (candidate.identifiers || {}) as Record<string, string | undefined>;
  const membership = candidate.membership;
  const item = membership.inLibrary && membership.itemID
    ? Zotero.Items.get(membership.itemID)
    : undefined;

  return {
    title: candidate.title || candidate.text || "",
    authors: candidate.authors || [],
    year: candidate.year,
    doi: identifiers.DOI,
    arxiv: identifiers.arXiv,
    url: candidate.url,
    venue: candidate.primaryVenue,
    citationCount: candidate.citationCount,
    isInfluential: candidate.isInfluential,
    paperID: candidate.paperID,
    inLibrary: membership.inLibrary,
    libraryID: item ? item.libraryID : undefined,
    itemKey: item ? String(item.key) : undefined,
    citekey: item && membership.itemID
      ? citekeyOf(membership.libraryID, membership.itemID)
      : undefined,
  };
}

export function bridgeRelationsFromSnapshot(
  subject: { libraryID: number; itemKey: string; citekey: string },
  snapshot: LiteratureSnapshot,
  citekeyOf: (libraryID: number, itemID: number) => string | undefined,
): BridgeRelations {
  return {
    libraryID: subject.libraryID,
    itemKey: subject.itemKey,
    citekey: subject.citekey,
    kind: snapshot.kind,
    loaded: true,
    source: snapshot.source,
    total: snapshot.total,
    count: snapshot.loaded,
    hasMore: snapshot.hasMore,
    items: snapshot.items.map((candidate) => relatedFromCandidate(candidate, citekeyOf)),
  };
}

export function bridgeRelationsUnloaded(
  subject: { libraryID: number; itemKey: string; citekey: string },
  kind: BridgeRelations["kind"],
): BridgeRelations {
  return {
    libraryID: subject.libraryID,
    itemKey: subject.itemKey,
    citekey: subject.citekey,
    kind,
    loaded: false,
    source: "",
    total: 0,
    count: 0,
    hasMore: false,
    items: [],
  };
}

function excerptOpenLink(scope: string, excerpt: ExcerptRecord): string | undefined {
  if (!excerpt.attachmentKey) { return; }
  // `page` is a position in the PDF. A page label is the printed number (often a
  // journal's), not a position, so without pageIndex only the annotation is named.
  const page = excerpt.pageIndex !== undefined ? String(excerpt.pageIndex + 1) : undefined;
  const query = [page ? `page=${page}` : "", `annotation=${encodeURIComponent(excerpt.annotationKey)}`]
    .filter(Boolean).join("&");
  return `zotero://open-pdf/${scope}/items/${excerpt.attachmentKey}?${query}`;
}

/** Project UniConnection's excerpt groups, adding display fields from live items. */
export function bridgeExcerptGroups(
  libraryID: number,
  groups: ExcerptGroup[],
  citekeyOf: (libraryID: number, itemID: number) => string | undefined,
): BridgeExcerptGroup[] {
  const scope = libraryScope(libraryID);
  return groups.flatMap((group) => {
    const separator = group.scopedKey.indexOf(":");
    const itemKey = group.scopedKey.slice(separator + 1);
    if (Number(group.scopedKey.slice(0, separator)) !== libraryID || !itemKey) { return []; }
    const found = group.missing
      ? undefined
      : Zotero.Items.getByLibraryAndKey(libraryID, itemKey) as Zotero.Item | false;
    const item = found && !found.deleted ? found : undefined;
    return [{
      libraryID,
      itemKey,
      inLibrary: Boolean(item),
      title: item ? stringField(item, "title") : "",
      authors: item ? creatorNames(item) : [],
      year: item ? yearOf(item) : undefined,
      citekey: item ? citekeyOf(libraryID, item.id) : undefined,
      excerpts: group.excerpts.map((excerpt) => ({
        annotationKey: excerpt.annotationKey,
        attachmentKey: excerpt.attachmentKey,
        pageLabel: excerpt.pageLabel,
        text: excerpt.text,
        open: excerptOpenLink(scope, excerpt),
      })),
    }];
  });
}

/** One Zotero library the consumer can scope a collection list to. */
export interface BridgeLibrary {
  libraryID: number;
  name: string;
  /** Zotero library type (`user`, `group`, …). */
  type: string;
}

/**
 * One collection under a library. Identity for external editors is
 * `libraryID` + `collectionKey`; numeric collection IDs stay internal.
 */
export interface BridgeCollection {
  libraryID: number;
  collectionKey: string;
  name: string;
  /** Parent collection key when nested; omitted for top-level collections. */
  parentKey?: string;
}

export interface BridgeCollections {
  libraries: BridgeLibrary[];
  collections: BridgeCollection[];
}

/** A paper row for the library / collection browser (Home's left column). */
export interface BridgeCollectionItem {
  libraryID: number;
  itemKey: string;
  title: string;
  authors: string[];
  year?: string;
  venue?: string;
  hasPDF: boolean;
  hasMarkdown: boolean;
  /** The paper has a Raw attachment (see `BridgePaperLinks.raw`). */
  hasRaw: boolean;
  /** The paper has a Raw Backup (see `BridgePaperLinks.rawBackup`). */
  hasRawBackup: boolean;
  /** The paper has a Canvas attachment (see `BridgePaperLinks.canvas`). */
  hasCanvas: boolean;
  dateAdded?: string;
}

export interface BridgeCollectionItems {
  scope: {
    libraryID: number;
    /** Absent when the scope is the whole library. */
    collectionKey?: string;
    name: string;
  };
  items: BridgeCollectionItem[];
}

function libraryName(libraryID: number): string {
  const library = (Zotero.Libraries as any).get?.(libraryID);
  return String(library?.name || library?.libraryType || `Library ${libraryID}`);
}

function collectionByLibraryAndKey(
  libraryID: number,
  collectionKey: string,
): Zotero.Collection | undefined {
  const api = Zotero.Collections as any;
  if (typeof api.getByLibraryAndKey === "function") {
    const found = api.getByLibraryAndKey(libraryID, collectionKey) as
      Zotero.Collection | false | undefined;
    if (found) { return found; }
  }
  const rows = api.getByLibrary?.(libraryID, true) as Zotero.Collection[] | false | undefined;
  if (!rows || !Array.isArray(rows)) { return undefined; }
  return rows.find((collection) => String((collection as any).key || "") === collectionKey);
}

/**
 * Flat list of libraries and their collections for a collection picker. Feeds are
 * left out: a citation to an RSS entry would not survive Zotero pruning it.
 */
export function bridgeCollections(): BridgeCollections {
  const libraries: BridgeLibrary[] = Zotero.Libraries.getAll()
    .filter((library) => library.libraryType !== "feed")
    .map((library) => {
      const libraryID = Number(library.libraryID);
      return {
        libraryID,
        name: String(library.name || library.libraryType || `Library ${libraryID}`),
        type: String(library.libraryType || "user"),
      };
    })
    .filter((entry) => Number.isInteger(entry.libraryID) && entry.libraryID > 0);

  const collections: BridgeCollection[] = [];
  for (const library of libraries) {
    const rows = Zotero.Collections.getByLibrary(library.libraryID, true) as
      Zotero.Collection[] | false | undefined;
    if (!rows || !Array.isArray(rows)) { continue; }

    const byID = new Map<number, Zotero.Collection>();
    for (const collection of rows) {
      if (collection && typeof collection.id === "number") {
        byID.set(collection.id, collection);
      }
    }

    for (const collection of rows) {
      if (!collection) { continue; }
      const collectionKey = String((collection as any).key || "");
      if (!collectionKey) { continue; }

      const parentID = Number((collection as any).parentID || 0);
      const parent = parentID > 0 ? byID.get(parentID) : undefined;
      const parentKey = parent ? String((parent as any).key || "") : "";

      collections.push({
        libraryID: library.libraryID,
        collectionKey,
        name: String(collection.name || "Untitled"),
        parentKey: parentKey || undefined,
      });
    }
  }

  return { libraries, collections };
}

/**
 * Papers filed directly in a collection, or every regular item in a library
 * when `collectionKey` is omitted. By default subcollections are separate
 * scopes; `includeSubcollections` adds their papers, like Zotero's "Show Items
 * from Subcollections".
 */
export async function bridgeCollectionItems(
  libraryID: number,
  collectionKey?: string,
  includeSubcollections = false,
): Promise<BridgeCollectionItems | { error: string; status: number }> {
  let collectionID: number | undefined;
  let name = libraryName(libraryID);

  if (collectionKey) {
    const collection = collectionByLibraryAndKey(libraryID, collectionKey);
    if (!collection) {
      return {
        status: 404,
        error: `no collection ${libraryID}/${collectionKey}`,
      };
    }
    collectionID = collection.id;
    name = String(collection.name || name);
  } else {
    const library = (Zotero.Libraries as any).get?.(libraryID);
    if (!library) {
      return { status: 404, error: `no library ${libraryID}` };
    }
  }

  const items = await literatureItemsInScope({
    libraryID,
    collectionID,
    collectionKey,
    name,
  }, { includeSubcollections });

  return {
    scope: {
      libraryID,
      collectionKey: collectionKey || undefined,
      name,
    },
    items: items.map((item) => {
      const files = attachmentSummary(item);
      const meta = literaturePaperMetadata(item, files);
      return {
        libraryID: meta.libraryID,
        itemKey: meta.itemKey,
        title: meta.title,
        authors: meta.creators,
        year: meta.year,
        venue: meta.publicationTitle,
        hasPDF: meta.hasPDF,
        hasMarkdown: meta.hasMarkdown,
        hasRaw: files.hasRaw,
        hasRawBackup: files.hasRawBackup,
        hasCanvas: files.hasCanvas,
        dateAdded: meta.dateAdded,
      };
    }),
  };
}
