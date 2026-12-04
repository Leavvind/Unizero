/**
 * Highlights staged for a paper's Canvas (docs/UNICONNECTION.md §8).
 *
 * In the reader, `Link` on a highlight of paper X names a
 * paper A. Zotero must not write X's Canvas itself (§3: Obsidian may have it open, and
 * two writers overwrite each other), so the choice is kept here as a request until
 * the Obsidian plugin takes it through `GET /canvas-staging`, writes the highlight
 * into Card A of X's Canvas, and confirms it with `POST /canvas-staging/ack`.
 *
 * Pure: the host keeps the queue in a file of the add-on's own data folder
 * (src/zotero/canvasStagingStore.ts) and builds requests from Zotero items.
 */

import { PDF_ANCHOR, type PaperRef } from "@unizero/links";

/** A paper as a request names it, with what a Card label needs. */
export interface StagedPaper extends PaperRef {
  title: string;
  authors: string[];
  year?: string;
}

/** The highlight to quote, with the `zotero://open-pdf` link back to it. */
export interface StagedAnnotation {
  key: string;
  /** The PDF attachment holding the annotation. */
  attachmentKey: string;
  text: string;
  comment?: string;
  /** Position in the PDF (pageIndex + 1), as the link carries it; not a printed label. */
  page?: number;
  /** The printed page label Zotero shows, when the PDF has one. */
  pageLabel?: string;
  link: string;
}

/** One pending request: quote `annotation` of `source` (X) in X's Canvas, in the Card of `target` (A). */
export interface StagedHighlight {
  /** Same source, target, and annotation give the same id, so staging again replaces the request. */
  id: string;
  /** Epoch ms of the menu action. */
  createdAt: number;
  source: StagedPaper;
  target: StagedPaper;
  annotation: StagedAnnotation;
}

/** Requests the plugin has not confirmed yet; past this, staging is refused rather than dropping old ones. */
export const MAX_STAGED = 1000;
/** Requests one `GET /canvas-staging` returns at most. */
export const STAGING_PAGE_MAX = 200;
export const STAGING_PAGE_DEFAULT = 50;
/** Ids one `POST /canvas-staging/ack` accepts. */
export const MAX_ACK_IDS = 500;
/** Source papers one `GET /canvas-staging?skip=` leaves out at most. */
export const MAX_SKIP_SOURCES = 200;

const MAX_TEXT = 20000;
const MAX_FIELD = 2000;
const MAX_AUTHORS = 50;
const KEY = /^[A-Za-z0-9]+$/;

export class StagingError extends Error {}

/** A source paper as `GET /canvas-staging?skip=` names it: `libraryID/itemKey`. */
export function stagedSourceKey(source: PaperRef): string {
  return `${source.libraryID}/${source.itemKey}`;
}

/**
 * The `skip` parameter of `GET /canvas-staging`: comma-separated source papers whose
 * requests the plugin cannot write yet, so they do not hide the ones behind them.
 * Malformed entries are ignored; past MAX_SKIP_SOURCES the rest are.
 */
export function parseSkipSources(value: unknown): Set<string> {
  if (typeof value !== "string" || !value) { return new Set(); }
  return new Set(value.split(",").map((part) => part.trim())
    .filter((part) => /^[1-9]\d*\/[A-Za-z0-9]+$/.test(part))
    .slice(0, MAX_SKIP_SOURCES));
}

export function stagedHighlightID(source: PaperRef, target: PaperRef, annotationKey: string): string {
  return `${source.libraryID}/${source.itemKey}>${target.libraryID}/${target.itemKey}#${annotationKey}`;
}

/**
 * The link Zotero itself writes for an annotation (`zotero://open-pdf/<scope>/items/<PDF>?page=N&annotation=K`),
 * so the quote is one evidence unit's PDF anchor (packages/links `PDF_ANCHOR`).
 */
export function annotationLink(scope: string, attachmentKey: string, annotationKey: string, page?: number): string {
  const query = [page !== undefined ? `page=${page}` : "", `annotation=${annotationKey}`].filter(Boolean).join("&");
  return `zotero://open-pdf/${scope}/items/${attachmentKey}?${query}`;
}

/** `pageIndex` from an annotation's position JSON, as a 1-based page; undefined when unreadable. */
export function pageFromPosition(position: unknown): number | undefined {
  let parsed = position;
  if (typeof position === "string") {
    try { parsed = JSON.parse(position); } catch { return undefined; }
  }
  const index = (parsed as { pageIndex?: unknown } | null)?.pageIndex;
  return Number.isSafeInteger(index) && (index as number) >= 0 ? (index as number) + 1 : undefined;
}

function fail(message: string): never {
  throw new StagingError(message);
}

function text(value: unknown, name: string, limit: number, required = true): string | undefined {
  if (value === undefined || value === null || value === "") {
    if (required) { fail(`${name} is required`); }
    return undefined;
  }
  if (typeof value !== "string") { fail(`${name} must be a string`); }
  return value.length > limit ? value.slice(0, limit) : value;
}

function ref(value: unknown, name: string): PaperRef {
  const candidate = value as Partial<PaperRef> | null;
  if (!candidate || typeof candidate !== "object") { fail(`${name} is required`); }
  if (!Number.isSafeInteger(candidate.libraryID) || (candidate.libraryID as number) < 1) { fail(`${name}.libraryID is invalid`); }
  if (typeof candidate.itemKey !== "string" || !KEY.test(candidate.itemKey)) { fail(`${name}.itemKey is invalid`); }
  return { libraryID: candidate.libraryID as number, itemKey: candidate.itemKey };
}

function paper(value: unknown, name: string): StagedPaper {
  const { libraryID, itemKey } = ref(value, name);
  const raw = value as Record<string, unknown>;
  const authors = Array.isArray(raw.authors)
    ? raw.authors.filter((author): author is string => typeof author === "string" && author.length > 0)
      .slice(0, MAX_AUTHORS).map((author) => author.slice(0, MAX_FIELD))
    : [];
  const year = text(raw.year, `${name}.year`, 16, false);
  return { libraryID, itemKey, title: text(raw.title, `${name}.title`, MAX_FIELD, false) ?? "", authors, ...(year ? { year } : {}) };
}

/** A request read back from the queue file; anything malformed is refused whole. */
export function parseStagedHighlight(value: unknown): StagedHighlight {
  const raw = value as Record<string, unknown> | null;
  if (!raw || typeof raw !== "object") { fail("request must be an object"); }
  const source = paper(raw.source, "source");
  const target = paper(raw.target, "target");
  const note = raw.annotation as Record<string, unknown> | null;
  if (!note || typeof note !== "object") { fail("annotation is required"); }
  const key = text(note.key, "annotation.key", 32)!;
  const attachmentKey = text(note.attachmentKey, "annotation.attachmentKey", 32)!;
  if (!KEY.test(key) || !KEY.test(attachmentKey)) { fail("annotation keys are invalid"); }
  const link = text(note.link, "annotation.link", MAX_FIELD)!;
  if (!PDF_ANCHOR.test(link)) { fail("annotation.link is not a Zotero PDF link"); }
  const quote = text(note.text, "annotation.text", MAX_TEXT)!;
  const comment = text(note.comment, "annotation.comment", MAX_TEXT, false);
  const pageLabel = text(note.pageLabel, "annotation.pageLabel", 64, false);
  const page = Number.isSafeInteger(note.page) && (note.page as number) > 0 ? note.page as number : undefined;
  const createdAt = Number.isFinite(raw.createdAt) ? raw.createdAt as number : 0;
  return {
    id: stagedHighlightID(source, target, key),
    createdAt,
    source,
    target,
    annotation: {
      key, attachmentKey, text: quote, link,
      ...(comment ? { comment } : {}),
      ...(page ? { page } : {}),
      ...(pageLabel ? { pageLabel } : {}),
    },
  };
}

/** The ids of a `POST /canvas-staging/ack` body. */
export function parseAckBody(value: unknown): string[] {
  const ids = (value as { ids?: unknown } | null)?.ids;
  if (!Array.isArray(ids)) { fail("ids must be an array"); }
  if (ids.length > MAX_ACK_IDS) { fail(`at most ${MAX_ACK_IDS} ids per request`); }
  return ids.map((id) => {
    if (typeof id !== "string" || !id || id.length > 200) { fail("every id must be a non-empty string"); }
    return id;
  });
}

/**
 * Pending requests in the order they were staged. Staging the same highlight for the
 * same paper again replaces the pending request (its comment may have changed) and
 * moves it to the end.
 */
export class StagingQueue {
  private readonly requests = new Map<string, StagedHighlight>();

  get size(): number {
    return this.requests.size;
  }

  /** Throws, changing nothing, when adding `ids` would pass MAX_STAGED. */
  assertRoom(ids: readonly string[]): void {
    const fresh = new Set(ids.filter((id) => !this.requests.has(id)));
    if (this.requests.size + fresh.size > MAX_STAGED) {
      fail(`${this.requests.size} highlights are already waiting for Obsidian; open Obsidian with the UniZero plugin to take them.`);
    }
  }

  /** Adds every request or none: past MAX_STAGED, nothing is added. */
  add(requests: readonly StagedHighlight[]): void {
    this.assertRoom(requests.map((request) => request.id));
    for (const request of requests) {
      this.requests.delete(request.id);
      this.requests.set(request.id, request);
    }
  }

  /** The oldest `limit` requests, leaving out those of the source papers in `skip`. */
  list(limit = STAGING_PAGE_DEFAULT, skip: ReadonlySet<string> = new Set()): StagedHighlight[] {
    const count = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, STAGING_PAGE_MAX) : STAGING_PAGE_DEFAULT;
    const page: StagedHighlight[] = [];
    for (const request of this.requests.values()) {
      if (page.length >= count) { break; }
      if (!skip.has(stagedSourceKey(request.source))) { page.push(request); }
    }
    return page;
  }

  /** Removes the confirmed requests; unknown ids (already confirmed) are ignored. */
  ack(ids: readonly string[]): number {
    let removed = 0;
    for (const id of ids) {
      if (this.requests.delete(id)) { removed += 1; }
    }
    return removed;
  }

  clear(): void {
    this.requests.clear();
  }

  toJSON(): { version: 1; requests: StagedHighlight[] } {
    return { version: 1, requests: [...this.requests.values()] };
  }

  /** Replaces the queue with a stored one, dropping entries that no longer parse. */
  restore(stored: unknown): void {
    this.requests.clear();
    const list = (stored as { requests?: unknown } | null)?.requests;
    if (!Array.isArray(list)) { return; }
    for (const entry of list.slice(0, MAX_STAGED)) {
      try {
        const request = parseStagedHighlight(entry);
        this.requests.set(request.id, request);
      } catch {
        // A hand-edited or truncated entry is dropped; the rest still reaches Obsidian.
      }
    }
  }
}
