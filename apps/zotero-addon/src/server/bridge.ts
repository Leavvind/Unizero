/**
 * Localhost bridge for external editors (primarily the Obsidian plugin).
 *
 * Zotero already runs an HTTP server on 127.0.0.1:23119 for its connector; adding
 * endpoints to it is the established way for a Zotero add-on to answer a process
 * it cannot be loaded into. That is what lets an Obsidian plugin render a paper
 * without shipping a second copy of the metadata, the reference cache, or the
 * identity rules.
 *
 * Load-bearing properties:
 *
 * - **Mostly read-only.** GET endpoints never mutate Zotero or the Paper catalog.
 *   `GET /artifacts` lists a paper's PDFs and generated attachments with their
 *   paths, so an agent reader (the UniZero MCP server) reads files the add-on names
 *   rather than re-deriving tags and records itself.
 *   The write-shaped exceptions all act on the user's own artifacts:
 *   `POST /convert` starts the same conversion job the Zotero item menu already
 *   runs; `POST /canvas` adds an empty `unizero:canvas` attachment to a paper that
 *   has none; `POST /trash` moves the paper's Raw or Canvas to Zotero's trash; and
 *   `POST /restore-raw` replaces Raw with a copy of Raw Backup, trashing the old
 *   one. `POST /vault-mentions` stores the Obsidian plugin's snapshot of paper links
 *   in Vault notes in the add-on's own cache, for Uniconnection's Citations; it
 *   touches no Zotero item. `POST /items` is the one import: it adds a paper by
 *   DOI, arXiv ID, or S2 ID (metadata resolved here, never taken from the body), or
 *   returns the item already holding it; it never edits or removes an item.
 *   `POST /canvas-staging/ack` removes highlights the plugin has written into a
 *   Canvas from the add-on's own staging queue (`GET /canvas-staging` lists them);
 *   it touches no Zotero item either.
 *   Nothing is erased, and none accepts bibliographic edits, Paper-catalog writes,
 *   or file contents from the editor.
 * - **No unrequested provider traffic.** Relations answer from cache. A cache miss
 *   returns `loaded: false` so the consumer can prompt, exactly as Unizero Home
 *   does; only an explicit `fetch=1` is allowed to reach the network. `GET
 *   /discover` and `POST /items` reach providers because calling them is the
 *   request. Opening a note must never turn into a silent round of provider calls.
 * - **Templates are listed, never started for.** `GET /templates` asks the paper
 *   runtime only when it is already running; a stopped runtime is reported as
 *   `available: false` rather than launched, as the Zotero item menu does.
 * - **Localhost only.** Zotero's server binds the loopback interface. Nothing here
 *   widens that, and no endpoint accepts an origin-supplied path or file target.
 *
 * `Zotero.Server.Endpoints` is not part of Zotero's typed public surface, so the
 * registration below is cast. It is, however, the only cross-process entry point
 * Zotero offers, and it has been stable for as long as the connector has existed.
 */

import { config, version } from "../../package.json";
import { convertItems } from "../features/conversion/commands";
import { defaultTemplateId, TEMPLATE_ID } from "../features/conversion/settings";
import {
  managedAttachment,
  rawBackupFile,
  restoreRawFromBackup,
  trashManagedArtifact,
  type ManagedArtifact,
} from "../zotero/artifactActions";
import { ensureCanvasAttachment } from "../zotero/canvasAdapter";
import { libraryAcceptsFiles, libraryEditable, libraryScope } from "../zotero/libraryScope";
import { rawBackupAttachment } from "../zotero/literatureCollectionAdapter";
import { pdfAttachment } from "../zotero/literatureCollectionAdapter";
import {
  listLinkSources,
  linkSourceLibraries,
  paperDocument,
  pdfDocumentURL,
  registerLinkSourceInvalidation,
  unregisterLinkSourceInvalidation,
} from "../zotero/linkSources";
import { LinkSourceDirectory, SourceDirectoryError } from "./linkSourceDirectory";
import { runtimeClient } from "../runtime-client/client";
import { health } from "../runtime-client/process";
import type Views from "../modules/views";
import { uniConnection } from "../modules/uniConnection";
import { parseVaultSnapshot, VaultSnapshotError } from "../modules/vaultMentionIndex";
import { vaultMentions } from "../zotero/vaultMentionStore";
import { canvasStaging } from "../zotero/canvasStagingStore";
import { parseAckBody, parseSkipSources, StagingError } from "../modules/canvasStaging";
import { resolveLibraryMembership } from "../modules/literatureRelations";
import {
  candidateBaseInfo,
  discoverPapers,
  DiscoveryRequestError,
  DiscoveryUnavailableError,
  parseDiscoveryQuery,
  parseImportRequest,
} from "../modules/paperDiscovery";
import { discoveryProviders, ImportTargetError, importDiscoveredPaper } from "../zotero/paperImport";
import type { LiteratureRelationKind } from "../modules/literatureRelations";
import {
  BRIDGE_API_VERSION,
  bridgeArtifacts,
  bridgeCanvas,
  bridgeCollectionItems,
  bridgeCollections,
  bridgeDiscoveredPaper,
  bridgePaperFromItem,
  bridgeExcerptGroups,
  bridgeRelationsFromSnapshot,
  bridgeRelationsUnloaded,
} from "./bridgePayloads";
import {
  citekeyForItem,
  isValidCitekey,
  libraryItem,
  pinnedCitekey,
  registerCitekeyInvalidation,
  resolveCitekey,
  suggestCitekeys,
  unregisterCitekeyInvalidation,
} from "./citekeys";

const ROOT = "/unizero/v1";
const PING = `${ROOT}/ping`;
const PAPER = `${ROOT}/paper`;
const ARTIFACTS = `${ROOT}/artifacts`;
const RELATIONS = `${ROOT}/relations`;
const SUGGEST = `${ROOT}/suggest`;
const COLLECTIONS = `${ROOT}/collections`;
const COLLECTION_ITEMS = `${ROOT}/collection-items`;
const CONVERT = `${ROOT}/convert`;
const TEMPLATES = `${ROOT}/templates`;
const CANVAS = `${ROOT}/canvas`;
const TRASH = `${ROOT}/trash`;
const RESTORE_RAW = `${ROOT}/restore-raw`;
const VAULT_MENTIONS = `${ROOT}/vault-mentions`;
const DISCOVER = `${ROOT}/discover`;
const ITEMS = `${ROOT}/items`;
const CANVAS_STAGING = `${ROOT}/canvas-staging`;
const CANVAS_STAGING_ACK = `${ROOT}/canvas-staging/ack`;


interface BridgeTemplate {
  id: string;
  name: string;
  description: string;
}

/** Templates of the running runtime, or null when it is not running. */
async function runningTemplates(): Promise<BridgeTemplate[] | null> {
  if (!(await health())) { return null; }
  const listed = (await runtimeClient.templates()).templates || [];
  return listed.map((template) => ({
    id: template.id,
    name: template.name || template.id,
    description: template.description || "",
  }));
}

const SUGGEST_LIMIT_DEFAULT = 20;
const SUGGEST_LIMIT_MAX = 100;

type BridgeResponse = [status: number, contentType: string, body: string];

interface RequestQuery {
  [name: string]: string | undefined;
}

/**
 * Pull query parameters out of whatever shape Zotero's server handed us.
 *
 * Zotero 7+ calls single-argument `init` with
 * `{ method, pathname, pathParams, searchParams, headers, data }`, where
 * `searchParams` is a `URLSearchParams`. Older docs and a few third-party
 * examples still talk about a plain `query` object or a raw query string; accept
 * those too so a future server change does not blank every endpoint again.
 *
 * This is load-bearing: reading the wrong field makes every paper lookup report
 * "citekey is required" and every `@` completion dump the alphabetically-first
 * slice of the library (empty needle → rank everything equally).
 */
function queryFromRequest(request: {
  searchParams?: { entries?: () => IterableIterator<[string, string]> };
  query?: RequestQuery | string;
} | null | undefined): RequestQuery {
  if (!request) { return {}; }

  const params = request.searchParams;
  if (params && typeof params.entries === "function") {
    const out: RequestQuery = {};
    for (const [key, value] of params.entries()) {
      out[key] = value;
    }
    return out;
  }

  if (typeof request.query === "string" && request.query) {
    const out: RequestQuery = {};
    for (const part of request.query.split("&")) {
      if (!part) { continue; }
      const split = part.indexOf("=");
      const rawName = split < 0 ? part : part.slice(0, split);
      const rawValue = split < 0 ? "" : part.slice(split + 1);
      try {
        out[decodeURIComponent(rawName)] = decodeURIComponent(rawValue);
      } catch {
        out[rawName] = rawValue;
      }
    }
    return out;
  }

  if (request.query && typeof request.query === "object") {
    return request.query;
  }

  return {};
}

function json(status: number, body: unknown): BridgeResponse {
  return [status, "application/json", JSON.stringify(body)];
}

function failure(status: number, message: string): BridgeResponse {
  return json(status, { error: message });
}

function optionalLibraryID(query: RequestQuery): number | undefined {
  const raw = Number(query.libraryID);
  return Number.isInteger(raw) ? raw : undefined;
}

function relationKind(value: string | undefined): LiteratureRelationKind | undefined {
  return value === "references" || value === "citations" || value === "relation"
    ? value
    : undefined;
}

function activeViews(): Views | undefined {
  return Zotero[config.addonInstance]?.views as Views | undefined;
}

type Lookup =
  | { found: false; response: BridgeResponse }
  | { found: true; citekey: string; ambiguous: boolean; item: Zotero.Item };

/**
 * Resolve a request to a live item.
 *
 * Preferred address is `libraryID` + `itemKey` — the durable pair external
 * editors write into notes. `citekey` remains as a secondary lookup so older
 * clients and hand-typed aliases still resolve; ambiguity is reported rather
 * than silently resolved when that path is used.
 */
async function lookup(query: RequestQuery): Promise<Lookup> {
  const itemKey = String(query.itemKey || "").trim();
  if (itemKey) {
    const libraryID = optionalLibraryID(query);
    if (libraryID === undefined) {
      return { found: false, response: failure(400, "libraryID is required with itemKey") };
    }
    if (!/^[A-Za-z0-9]+$/.test(itemKey)) {
      return { found: false, response: failure(400, "itemKey contains unsupported characters") };
    }

    const item = libraryItem(libraryID, itemKey);
    if (!item) {
      return {
        found: false,
        response: failure(404, `no item ${libraryID}/${itemKey}`),
      };
    }

    let citekey = "";
    try {
      citekey = citekeyForItem(item);
    } catch {
      citekey = itemKey;
    }
    return { found: true, citekey, ambiguous: false, item };
  }

  const citekey = String(query.citekey || "").trim();
  if (!citekey) {
    return {
      found: false,
      response: failure(400, "itemKey (with libraryID) or citekey is required"),
    };
  }
  if (!isValidCitekey(citekey)) {
    return {
      found: false,
      response: failure(400, "citekey contains unsupported characters"),
    };
  }

  const miss: Lookup = {
    found: false,
    response: failure(404, `no item matches @${citekey}`),
  };

  const resolution = await resolveCitekey(citekey, optionalLibraryID(query));
  if (!resolution) { return miss; }

  const item = libraryItem(resolution.libraryID, resolution.itemKey);
  // The index can outlive a delete by as long as it takes the notifier to fire.
  // Report that as a miss rather than as a server fault.
  if (!item) { return miss; }

  return { found: true, citekey, ambiguous: resolution.ambiguous, item };
}

/** Citekey lookup for a related result that is already in the library. */
function citekeyForLibraryItem(libraryID: number, itemID: number): string | undefined {
  const item = Zotero.Items.get(itemID) as Zotero.Item | false;
  if (!item || item.libraryID !== libraryID) { return; }
  try {
    return citekeyForItem(item);
  } catch {
    // A related row is worth showing without a citekey; it is not worth failing
    // the whole relations response over one item with unreadable fields.
    return undefined;
  }
}

async function handlePing(): Promise<BridgeResponse> {
  return json(200, {
    product: "unizero",
    addonVersion: version,
    api: BRIDGE_API_VERSION,
    capabilities: [
      "paper",
      "relations",
      "suggest",
      "collections",
      "collection-items",
      "convert",
      "templates",
      "canvas",
      "trash",
      "restore-raw",
      "subcollections",
      "artifacts",
      "markdown-attachments",
      "link-sources",
      "link-targets",
      "excerpts",
      "vault-mentions",
      "discover",
      "import",
      "canvas-staging",
      "canvas-staging-skip",
    ],
    ready: Boolean(activeViews()),
  });
}

async function handlePaper(query: RequestQuery): Promise<BridgeResponse> {
  const found = await lookup(query);
  if (!found.found) { return found.response; }

  const paper = await bridgePaperFromItem(found.item, found.citekey, {
    pinned: Boolean(pinnedCitekey(found.item)),
    ambiguous: found.ambiguous,
  });
  return json(200, paper);
}

async function handleArtifacts(query: RequestQuery): Promise<BridgeResponse> {
  const found = await lookup(query);
  if (!found.found) { return found.response; }
  return json(200, await bridgeArtifacts(found.item));
}

const sourceDirectory = new LinkSourceDirectory(linkSourceLibraries, listLinkSources);
async function handleLinkSources(query: RequestQuery): Promise<BridgeResponse> {
  try { return json(200, await sourceDirectory.page(query)); }
  catch (error) {
    if (error instanceof SourceDirectoryError) { return failure(error.status, error.message); }
    throw error;
  }
}

async function handleLinkTarget(query: RequestQuery): Promise<BridgeResponse> {
  const found = await lookup(query);
  if (!found.found) { return found.response; }
  const key = query.attachment;
  if (key !== undefined && !/^[A-Za-z0-9]+$/.test(key)) { return failure(400, "Invalid attachment key"); }
  if (query.action === "markdown") {
    const source = await paperDocument(found.item, key);
    return source ? json(200, { source }) : failure(404, "The requested Markdown attachment is unavailable");
  }
  if (query.action !== "pdf") { return failure(400, "action must be markdown or pdf"); }
  const attachment = key ? found.item.getAttachments().map((id) => Zotero.Items.get(id))
    .find((item) => item && !item.deleted && item.libraryID === found.item.libraryID && item.key === key
      && item.attachmentContentType === "application/pdf") : pdfAttachment(found.item);
  if (!attachment) { return failure(404, "The requested PDF attachment is unavailable"); }
  return json(200, { url: pdfDocumentURL(attachment), attachmentKey: String(attachment.key) });
}

async function handleRelations(query: RequestQuery): Promise<BridgeResponse> {
  const kind = relationKind(query.kind);
  if (!kind) {
    return failure(400, "kind must be references, citations, or relation");
  }

  const views = activeViews();
  if (!views) {
    return failure(503, "Unizero is still starting; no Zotero window is loaded yet");
  }

  const found = await lookup(query);
  if (!found.found) { return found.response; }

  const subject = {
    libraryID: found.item.libraryID,
    itemKey: String(found.item.key),
    citekey: found.citekey,
  };

  const fetch = query.fetch === "1" || query.fetch === "true";
  const snapshot = fetch
    ? await views.getLiteratureSnapshot(found.item, kind, false, { recordDiscovery: false })
    : await views.getCachedLiteratureSnapshot(found.item, kind);
  const relations = snapshot
    ? bridgeRelationsFromSnapshot(subject, snapshot, citekeyForLibraryItem)
    : bridgeRelationsUnloaded(subject, kind);
  // The user's quoted passages come from their notes, not the providers, so they
  // are answered whether or not the provider cache is loaded. They are an
  // addition: if reading them fails, the relations still answer, without the
  // field, as an older add-on would.
  if (kind !== "relation") {
    try {
      const groups = kind === "references"
        ? await uniConnection.excerptsFrom(found.item)
        : await uniConnection.excerptsAbout(found.item);
      relations.excerpts = bridgeExcerptGroups(
        found.item.libraryID,
        groups,
        citekeyForLibraryItem,
      );
    } catch (error) {
      ztoolkit.log("[bridge] reading excerpts failed", error);
    }
  }
  return json(200, relations);
}

async function handleSuggest(query: RequestQuery): Promise<BridgeResponse> {
  const requested = Number(query.limit);
  const limit = Number.isInteger(requested) && requested > 0
    ? Math.min(requested, SUGGEST_LIMIT_MAX)
    : SUGGEST_LIMIT_DEFAULT;
  const items = await suggestCitekeys(
    String(query.q || ""),
    limit,
    optionalLibraryID(query),
  );
  return json(200, { items });
}

/** Library + collection tree for the Obsidian library pane picker. */
async function handleCollections(): Promise<BridgeResponse> {
  return json(200, bridgeCollections());
}

/**
 * Papers in one collection (or the whole library when `collectionKey` is
 * omitted), with its subcollections' papers when `subcollections=1`. Read-only
 * membership; never fetches providers.
 */
async function handleCollectionItems(query: RequestQuery): Promise<BridgeResponse> {
  const libraryID = optionalLibraryID(query);
  if (libraryID === undefined) {
    return failure(400, "libraryID is required");
  }
  if (libraryID <= 0) {
    return failure(400, "libraryID must be a positive integer");
  }

  const rawKey = String(query.collectionKey || "").trim();
  if (rawKey && !/^[A-Za-z0-9]+$/.test(rawKey)) {
    return failure(400, "collectionKey contains unsupported characters");
  }

  const result = await bridgeCollectionItems(
    libraryID,
    rawKey || undefined,
    String(query.subcollections || "") === "1",
  );
  if ("error" in result) {
    return failure(result.status, result.error);
  }
  return json(200, result);
}

/**
 * Start Markdown conversion for one paper — the same path as the Zotero item
 * menu ("Generate Markdown from template").
 *
 * Conversion takes minutes (runtime job + artifact registration). The HTTP
 * response returns as soon as the job is *accepted for running*, not when it
 * finishes; progress lives in the UniZero panel inside Zotero. Fire-and-forget
 * is intentional so an Obsidian click does not hold a localhost socket open for
 * the whole run.
 */
async function handleTemplates(): Promise<BridgeResponse> {
  const templates = await runningTemplates();
  return json(200, {
    available: templates !== null,
    defaultTemplate: defaultTemplateId(),
    templates: templates || [],
  });
}

async function handleConvert(query: RequestQuery): Promise<BridgeResponse> {
  const found = await lookup(query);
  if (!found.found) { return found.response; }

  // `template` is optional; without it the user's default template runs.
  const templateId = (query.template || "").trim() || defaultTemplateId();
  if (!TEMPLATE_ID.test(templateId)) {
    return failure(400, `invalid template id "${templateId}"`);
  }
  let templateName = templateId;
  // A running runtime can confirm the template now; a stopped one is started by
  // the conversion command, which reports an unknown template in the panel.
  const templates = await runningTemplates().catch(() => null);
  if (templates) {
    const known = templates.find((template) => template.id === templateId);
    if (!known) { return failure(404, `no conversion template "${templateId}"`); }
    templateName = known.name;
  }

  const mainWindow = resolveMainWindow();
  if (!mainWindow) {
    return failure(503, "No Zotero window is open; open Zotero and try again");
  }

  const libraryID = found.item.libraryID;
  const itemKey = String(found.item.key);

  void convertItems(
    mainWindow,
    [found.item],
    templateId,
    templateName,
  ).catch((error) => {
    ztoolkit.log("[bridge:convert] background conversion failed", error);
    Zotero.logError(error as Error);
  });

  return json(202, {
    accepted: true,
    libraryID,
    itemKey,
    template: templateId,
    message:
      `Conversion (${templateName}) started in Zotero. Watch the UniZero panel for progress.`,
  });
}

/**
 * The paper's Canvas attachment, created empty when it has none. Repeating the
 * request returns the same attachment; nothing here writes into an existing one.
 */
async function handleCanvas(query: RequestQuery): Promise<BridgeResponse> {
  const found = await lookup(query);
  if (!found.found) { return found.response; }
  if (!found.item.isRegularItem()) {
    return failure(400, "only a regular item can have a Canvas");
  }

  const result = await ensureCanvasAttachment(found.item)
    .catch((error: unknown) => {
      if (!libraryAcceptsFiles(found.item.libraryID)) { return undefined; }
      throw error;
    });
  if (!result) {
    return failure(403, "this Zotero library does not allow new attachment files");
  }
  return json(result.created ? 201 : 200, await bridgeCanvas(
    found.item, result.attachment, result.created,
  ));
}

function managedKind(value: string | undefined): ManagedArtifact | undefined {
  return value === "raw" || value === "canvas" ? value : undefined;
}

/** Move the paper's Raw or Canvas (`kind`) to Zotero's trash. */
async function handleTrash(query: RequestQuery): Promise<BridgeResponse> {
  const kind = managedKind(query.kind);
  if (!kind) { return failure(400, "kind must be raw or canvas"); }
  const found = await lookup(query);
  if (!found.found) { return found.response; }
  if (!managedAttachment(found.item, kind)) {
    return failure(404, `this paper has no ${kind === "raw" ? "Raw" : "Canvas"}`);
  }
  if (!libraryEditable(found.item.libraryID)) {
    return failure(403, "this Zotero library is read-only");
  }

  const trashed = await trashManagedArtifact(found.item, kind);
  return json(200, {
    libraryID: found.item.libraryID,
    itemKey: String(found.item.key),
    kind,
    trashed: Boolean(trashed),
    attachmentKey: trashed ? String(trashed.key) : undefined,
  });
}

/** Replace the paper's Raw with a copy of its Raw Backup; the old Raw is trashed. */
async function handleRestoreRaw(query: RequestQuery): Promise<BridgeResponse> {
  const found = await lookup(query);
  if (!found.found) { return found.response; }
  if (!libraryAcceptsFiles(found.item.libraryID)) {
    return failure(403, "this Zotero library does not allow new attachment files");
  }

  const backup = rawBackupAttachment(found.item);
  if (!backup) { return failure(404, "this paper has no Raw Backup"); }
  if (!(await rawBackupFile(backup))) {
    return failure(409, "the Raw Backup file is not on this machine");
  }

  const raw = await restoreRawFromBackup(found.item);
  return json(200, {
    libraryID: found.item.libraryID,
    itemKey: String(found.item.key),
    raw: `zotero://select/${libraryScope(raw.libraryID)}/items/${raw.key}`,
    rawPath: await raw.getFilePathAsync().catch(() => undefined) || undefined,
  });
}

/**
 * Replace one Vault's snapshot of the paper links written in its notes, sent by the
 * Obsidian plugin (docs/UNICONNECTION.md §3). It feeds Uniconnection's Citations
 * only: no Zotero item, attachment, note, or file outside the add-on's own cache is
 * touched, and the note paths it carries are labels, never read or opened here.
 */
async function handleVaultMentions(_query: RequestQuery, body: unknown): Promise<BridgeResponse> {
  let snapshot;
  try {
    snapshot = parseVaultSnapshot(typeof body === "string" ? JSON.parse(body) : body, Date.now());
  } catch (error) {
    if (error instanceof VaultSnapshotError || error instanceof SyntaxError) {
      return failure(400, error.message);
    }
    throw error;
  }
  await vaultMentions.put(snapshot);
  return json(200, { vaultID: snapshot.vaultID, mentions: snapshot.mentions.length });
}

/**
 * Search providers for papers, online. Only this explicit request reaches the
 * network; nothing here changes Zotero. With `libraryID`, each result says
 * whether that library already holds it.
 */
async function handleDiscover(query: RequestQuery): Promise<BridgeResponse> {
  const parsed = parseDiscoveryQuery(query.q);
  if (!parsed) { return failure(400, "q is required"); }
  const libraryID = optionalLibraryID(query);
  if (query.libraryID !== undefined && (libraryID === undefined || !Zotero.Libraries.get(libraryID))) {
    return failure(404, `no library ${query.libraryID}`);
  }
  let result;
  try {
    // discoverPapers clamps the limit and falls back to its default.
    result = await discoverPapers(parsed, Number(query.limit), discoveryProviders);
  } catch (error) {
    if (error instanceof DiscoveryUnavailableError) { return failure(502, error.message); }
    throw error;
  }
  const infos = result.items.map(candidateBaseInfo);
  const membership = libraryID === undefined
    ? undefined
    : await resolveLibraryMembership(libraryID, infos);
  return json(200, {
    query: String(query.q || "").trim(),
    kind: result.kind,
    source: result.source,
    items: result.items.map((candidate, index) =>
      bridgeDiscoveredPaper(candidate, membership?.get(infos[index]))),
  });
}

/**
 * Add one paper to a library by identifier, or return the item that already
 * holds it. The body names identifiers only; the add-on resolves the metadata.
 * Creates at most one regular item and never edits or removes an existing one.
 */
async function handleItems(_query: RequestQuery, body: unknown): Promise<BridgeResponse> {
  let request;
  try {
    request = parseImportRequest(typeof body === "string" ? JSON.parse(body) : body);
  } catch (error) {
    if (error instanceof DiscoveryRequestError || error instanceof SyntaxError) {
      return failure(400, error.message);
    }
    throw error;
  }
  try {
    const { item, created } = await importDiscoveredPaper(request);
    return json(created ? 201 : 200, {
      libraryID: item.libraryID,
      itemKey: String(item.key),
      title: String(item.getField("title") || ""),
      created,
    });
  } catch (error) {
    if (error instanceof ImportTargetError) { return failure(error.status, error.message); }
    throw error;
  }
}

/**
 * Highlights staged in the reader for a paper's Canvas (docs/UNICONNECTION.md §8),
 * oldest first, for the Obsidian plugin to write. `skip` (`libraryID/itemKey,…`)
 * leaves out source papers whose Canvas the plugin cannot write yet, so their
 * requests do not hide newer ones. Listing changes nothing: a request stays until
 * `POST /canvas-staging/ack` confirms it.
 */
async function handleCanvasStaging(query: RequestQuery): Promise<BridgeResponse> {
  const limit = Number(query.limit);
  return json(200, await canvasStaging.list(Number.isInteger(limit) ? limit : undefined, parseSkipSources(query.skip)));
}

/**
 * Forget staged highlights the plugin has written into their Canvas (JSON body
 * `{ ids }`). Only the add-on's own queue changes; unknown ids are ignored, so a
 * repeated confirmation is harmless.
 */
async function handleCanvasStagingAck(_query: RequestQuery, body: unknown): Promise<BridgeResponse> {
  let ids;
  try {
    ids = parseAckBody(typeof body === "string" ? JSON.parse(body) : body);
  } catch (error) {
    if (error instanceof StagingError || error instanceof SyntaxError) {
      return failure(400, error.message);
    }
    throw error;
  }
  return json(200, await canvasStaging.ack(ids));
}

/** Prefer the frontmost main window; fall back to any open one. */
function resolveMainWindow(): Window | null {
  try {
    const getMainWindows = (Zotero as any).getMainWindows as (() => Window[]) | undefined;
    if (typeof getMainWindows === "function") {
      const windows = getMainWindows();
      if (windows?.length) { return windows[0]; }
    }
  } catch {
    // Fall through to the single-window helper.
  }
  try {
    const win = (Zotero as any).getMainWindow?.() as Window | undefined;
    return win || null;
  } catch {
    return null;
  }
}

/**
 * Wrap a handler in Zotero's endpoint object shape.
 *
 * `init` returns a promise resolving to `[status, contentType, body]`, the form
 * Zotero's own connector endpoints use. Every rejection is converted here: an
 * endpoint that throws past Zotero's dispatcher leaves the request hanging, and a
 * consumer waiting on a socket has no way to tell that apart from a slow query.
 */
function endpointFor(
  name: string,
  handler: (query: RequestQuery, body?: unknown) => Promise<BridgeResponse>,
  methods: string[] = ["GET"],
) {
  return function BridgeEndpoint(this: Record<string, unknown>) {
    this.supportedMethods = methods;
    this.supportedDataTypes = ["application/json"];
    this.init = async (request: {
      searchParams?: { entries?: () => IterableIterator<[string, string]> };
      query?: RequestQuery | string;
      /** A POST body, which Zotero parses when it is sent as JSON. */
      data?: unknown;
    }): Promise<BridgeResponse> => {
      try {
        return await handler(queryFromRequest(request), request?.data);
      } catch (error) {
        ztoolkit.log(`[bridge:${name}] failed`, error);
        Zotero.logError(error as Error);
        return failure(500, (error as Error)?.message || "bridge request failed");
      }
    };
  };
}

const endpoints: Record<string, () => void> = {
  [PING]: endpointFor("ping", handlePing),
  [PAPER]: endpointFor("paper", handlePaper),
  [ARTIFACTS]: endpointFor("artifacts", handleArtifacts),
  [`${ROOT}/link-sources`]: endpointFor("link-sources", handleLinkSources),
  [`${ROOT}/link-target`]: endpointFor("link-target", handleLinkTarget),
  [RELATIONS]: endpointFor("relations", handleRelations),
  [SUGGEST]: endpointFor("suggest", handleSuggest),
  [COLLECTIONS]: endpointFor("collections", handleCollections),
  [COLLECTION_ITEMS]: endpointFor("collection-items", handleCollectionItems),
  [CONVERT]: endpointFor("convert", handleConvert, ["POST"]),
  [TEMPLATES]: endpointFor("templates", handleTemplates),
  [CANVAS]: endpointFor("canvas", handleCanvas, ["POST"]),
  [TRASH]: endpointFor("trash", handleTrash, ["POST"]),
  [RESTORE_RAW]: endpointFor("restore-raw", handleRestoreRaw, ["POST"]),
  [VAULT_MENTIONS]: endpointFor("vault-mentions", handleVaultMentions, ["POST"]),
  [DISCOVER]: endpointFor("discover", handleDiscover),
  [ITEMS]: endpointFor("items", handleItems, ["POST"]),
  [CANVAS_STAGING]: endpointFor("canvas-staging", handleCanvasStaging),
  [CANVAS_STAGING_ACK]: endpointFor("canvas-staging-ack", handleCanvasStagingAck, ["POST"]),
};

let registered = false;

/** Idempotent: endpoints are process-wide, not per-window. */
export function registerBridgeEndpoints(): void {
  if (registered) { return; }
  const table = (Zotero as any).Server?.Endpoints as Record<string, unknown> | undefined;
  if (!table) {
    ztoolkit.log("[bridge] Zotero's HTTP server is unavailable; endpoints not registered");
    return;
  }

  for (const [path, endpoint] of Object.entries(endpoints)) {
    if (table[path]) {
      // Another build of this add-on, or a stale registration from a reload.
      // Overwriting is correct; silently doubling up is not.
      ztoolkit.log(`[bridge] replacing existing endpoint ${path}`);
    }
    table[path] = endpoint;
  }
  registerCitekeyInvalidation();
  registerLinkSourceInvalidation();
  registered = true;
}

export function unregisterBridgeEndpoints(): void {
  sourceDirectory.clear();
  if (!registered) { return; }
  const table = (Zotero as any).Server?.Endpoints as Record<string, unknown> | undefined;
  if (table) {
    for (const [path, endpoint] of Object.entries(endpoints)) {
      if (table[path] === endpoint) { delete table[path]; }
    }
  }
  unregisterCitekeyInvalidation();
  unregisterLinkSourceInvalidation();
  registered = false;
}
