/**
 * Zotero side of "highlight → @ paper → Canvas staging area" (docs/UNICONNECTION.md §8):
 * reading the highlights a reader menu names and turning them into requests for
 * the Obsidian plugin. The only Zotero write is creating the paper's empty Canvas
 * when it has none, the same `+ Canvas` path Uniconnection uses.
 */

import {
  annotationLink,
  pageFromPosition,
  stagedHighlightID,
  type StagedHighlight,
  type StagedPaper,
} from "../modules/canvasStaging";
import { canvasStaging } from "./canvasStagingStore";
import { ensureCanvasAttachment } from "./canvasAdapter";
import { libraryAcceptsFiles, libraryScope } from "./libraryScope";
import { libraryHit } from "./librarySearch";

/** Annotation types that quote text from the page. */
const QUOTING_TYPES = new Set(["highlight", "underline"]);

/** The regular item a PDF attachment belongs to; undefined for a standalone PDF. */
export function paperOfAttachment(attachment: Zotero.Item | undefined | null): Zotero.Item | undefined {
  if (!attachment?.parentItemID) { return undefined; }
  const parent = Zotero.Items.get(attachment.parentItemID) as Zotero.Item | false;
  return parent && parent.isRegularItem() && !parent.deleted ? parent : undefined;
}

/** The highlights among `keys` on `attachment` that carry text to quote, in reading order. */
export function quotableAnnotations(attachment: Zotero.Item, keys: readonly string[]): Zotero.Item[] {
  const found: Zotero.Item[] = [];
  for (const key of new Set(keys)) {
    const annotation = Zotero.Items.getByLibraryAndKey(attachment.libraryID, key) as Zotero.Item | false;
    if (!annotation || annotation.deleted || !annotation.isAnnotation?.()) { continue; }
    if (annotation.parentItemID !== attachment.id) { continue; }
    if (!QUOTING_TYPES.has(String(annotation.annotationType))) { continue; }
    if (!String(annotation.annotationText || "").trim()) { continue; }
    found.push(annotation);
  }
  return found.sort((a, b) =>
    String(a.annotationSortIndex || "").localeCompare(String(b.annotationSortIndex || "")));
}

export function stagedPaper(item: Zotero.Item): StagedPaper {
  const hit = libraryHit(item);
  return {
    libraryID: hit.libraryID,
    itemKey: hit.itemKey,
    title: hit.title,
    authors: hit.authors,
    ...(hit.year ? { year: hit.year } : {}),
  };
}

function stagedHighlight(source: StagedPaper, target: StagedPaper, annotation: Zotero.Item, now: number): StagedHighlight {
  const attachment = Zotero.Items.get(annotation.parentItemID as number) as Zotero.Item;
  const page = pageFromPosition(annotation.annotationPosition);
  const comment = String(annotation.annotationComment || "").trim();
  const pageLabel = String(annotation.annotationPageLabel || "").trim();
  return {
    id: stagedHighlightID(source, target, String(annotation.key)),
    createdAt: now,
    source,
    target,
    annotation: {
      key: String(annotation.key),
      attachmentKey: String(attachment.key),
      text: String(annotation.annotationText || "").trim(),
      link: annotationLink(libraryScope(attachment.libraryID), String(attachment.key), String(annotation.key), page),
      ...(comment ? { comment } : {}),
      ...(page ? { page } : {}),
      ...(pageLabel ? { pageLabel } : {}),
    },
  };
}

export class StagingRefused extends Error {}

/**
 * Stage `annotations` of `source` (X) for each `target`'s Card in X's Canvas,
 * creating X's empty Canvas first when it has none. All requests are queued
 * together (all or none), and a queue that cannot take them refuses before the
 * Canvas is created; returns whether X's Canvas was created.
 */
export async function stageHighlights(
  source: Zotero.Item,
  targets: readonly Zotero.Item[],
  annotations: readonly Zotero.Item[],
): Promise<{ canvasCreated: boolean; staged: number }> {
  if (!annotations.length) { throw new StagingRefused("No highlight with text to quote."); }
  if (!targets.length) { return { canvasCreated: false, staged: 0 }; }
  const now = Date.now();
  const from = stagedPaper(source);
  const requests: StagedHighlight[] = [];
  for (const target of targets) {
    const to = stagedPaper(target);
    for (const annotation of annotations) {
      requests.push(stagedHighlight(from, to, annotation, now));
    }
  }
  await canvasStaging.assertRoom(requests);
  let canvasCreated = false;
  try {
    canvasCreated = (await ensureCanvasAttachment(source)).created;
  } catch (error) {
    if (!libraryAcceptsFiles(source.libraryID)) {
      throw new StagingRefused("This library does not allow new attachment files, so the paper cannot have a Canvas.");
    }
    throw error;
  }
  await canvasStaging.add(requests);
  return { canvasCreated, staged: annotations.length };
}
