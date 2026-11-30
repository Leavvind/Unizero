import { edgeIdentities, identityKeys } from "./edgeIdentity";
import { readItemPaperIdentifiers } from "./itemIdentifiers";
import type { RelationSourceKey } from "./mergeRelations";

export type LiteratureRelationKind = "references" | "relation" | "citations";
export type LiteratureLibraryRelation = "cites" | "coupled";

/** One provider's contribution to a relation, as the explorer's source picker sees it. */
export interface LiteratureSourceView {
  key: RelationSourceKey;
  name: string;
  status: string;
  count: number;
  total: number;
  hasMore: boolean;
}

export interface LibraryMembership {
  inLibrary: boolean;
  libraryID: number;
  itemID?: number;
}

export interface LiteratureCandidate {
  identifiers: ItemBaseInfo["identifiers"];
  title: string;
  authors: string[];
  year?: string;
  type?: string;
  text?: string;
  url?: string;
  primaryVenue?: string;
  publicationLevel?: string;
  abstract?: string;
  citationCount?: number;
  influentialCitationCount?: number;
  isInfluential?: boolean;
  intents?: string[];
  contexts?: string[];
  sourceOrder?: number;
  source?: string;
  /** Stable internal catalog identity once a snapshot has been observed. */
  paperID?: string;
  /** Derived library-only relationships shown by the Relation explorer tab. */
  relationTypes?: LiteratureLibraryRelation[];
  /** Number of distinct cached references shared with the seed paper. */
  sharedReferences?: number;
  membership: LibraryMembership;
}

export interface LiteratureSnapshot {
  kind: LiteratureRelationKind;
  seed: {
    libraryID: number;
    itemKey: string;
    title: string;
  };
  source: string;
  total: number;
  loaded: number;
  hasMore: boolean;
  /** The merged, deduplicated list — what the "Combined" source shows. */
  items: LiteratureCandidate[];
  /** Per-source summary for the source picker; empty when no breakdown exists. */
  sources: LiteratureSourceView[];
  /** Each source's own candidate list, so switching sources needs no round trip. */
  bySource: Partial<Record<RelationSourceKey, LiteratureCandidate[]>>;
}

export interface LiteratureCollectionScope {
  libraryID: number;
  collectionID?: number;
  /** Stable Zotero key used by Project identity and future cross-device sync. */
  collectionKey?: string;
  name: string;
}

export interface LiteratureLoadStatus {
  loaded: boolean;
  count: number;
  total: number;
  /** When this relation was last fetched/saved (epoch ms); undefined if never loaded. */
  savedAt?: number;
}

export interface LiteratureCollectionPaper {
  libraryID: number;
  itemID: number;
  itemKey: string;
  title: string;
  creators: string[];
  year?: string;
  dateAdded: string;
  publicationTitle?: string;
  hasPDF: boolean;
  hasMarkdown: boolean;
  references: LiteratureLoadStatus;
  citations: LiteratureLoadStatus;
}

function normalTitle(value: unknown): string {
  return String(value || "")
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

interface TitleEntry {
  item: Zotero.Item;
  keys: IdentityKeys;
  year?: string;
}

interface LibraryMembershipIndex {
  byIdentity: Map<string, Zotero.Item>;
  /** Every item under each normalised title, in library order. */
  byTitle: Map<string, TitleEntry[]>;
}

type IdentityKeys = ReturnType<typeof identityKeys>;

function yearOf(value: unknown): string | undefined {
  return String(value ?? "").match(/\d{4}/)?.[0];
}

/**
 * Whether two records that share a title may still be one paper: no scheme names
 * them differently (a DOI against another DOI, say), and, when `sameYear` is
 * asked for, they do not carry different years.
 */
export function titleMatchAgrees(
  entry: { keys: IdentityKeys; year?: string },
  item: { keys: IdentityKeys; year?: string },
  sameYear = false,
): boolean {
  for (const scheme of ["doi", "arxiv", "s2"] as const) {
    if (entry.keys[scheme] && item.keys[scheme] && entry.keys[scheme] !== item.keys[scheme]) { return false; }
  }
  return !sameYear || !entry.year || !item.year || entry.year === item.year;
}

/**
 * A full library scan and index rebuild is the expensive part of membership
 * resolution, and the explorer resolves membership repeatedly within one session
 * (snapshot plus section marking for a view, then again as the user clicks through
 * papers). The index is memoised per library for a short window so those bursts
 * reuse one scan, while the TTL still lets outside edits surface on their own.
 * Our own imports call {@link invalidateLibraryMembership} so a freshly added
 * paper is never reported as absent.
 */
const MEMBERSHIP_INDEX_TTL_MS = 10_000;
const membershipIndexCache = new Map<
  number,
  { builtAt: number; index: LibraryMembershipIndex }
>();

export function invalidateLibraryMembership(libraryID?: number): void {
  if (libraryID === undefined) {
    membershipIndexCache.clear();
  } else {
    membershipIndexCache.delete(libraryID);
  }
}

async function libraryMembershipIndex(
  libraryID: number,
): Promise<LibraryMembershipIndex> {
  const cached = membershipIndexCache.get(libraryID);
  if (cached && Date.now() - cached.builtAt < MEMBERSHIP_INDEX_TTL_MS) {
    return cached.index;
  }
  const items = (await Zotero.Items.getAll(libraryID))
    .filter((item: Zotero.Item) => item.isRegularItem?.());
  const byIdentity = new Map<string, Zotero.Item>();
  const byTitle = new Map<string, TitleEntry[]>();

  for (const item of items) {
    const identifiers = readItemPaperIdentifiers(item);
    // Keyed exactly as edgeIdentity names a record, so either side normalises alike.
    const keys = identityKeys({
      DOI: identifiers.doi,
      arXiv: identifiers.arxiv,
      paperID: identifiers.semanticScholarPaperId,
    });
    for (const key of [keys.doi, keys.arxiv, keys.s2]) {
      if (key && !byIdentity.has(key)) { byIdentity.set(key, item); }
    }
    const title = normalTitle(item.getField("title"));
    if (title.length >= 12) {
      const entry = { item, keys, year: yearOf(item.getField("date")) };
      const list = byTitle.get(title);
      if (list) { list.push(entry); } else { byTitle.set(title, [entry]); }
    }
  }

  const index = { byIdentity, byTitle };
  membershipIndexCache.set(libraryID, { builtAt: Date.now(), index });
  return index;
}

/**
 * Resolve membership in the seed paper's library in one pass.
 *
 * Membership is deliberately derived from Zotero rather than provider caches:
 * those are long lived, while users can add or remove a paper at any moment.
 * Keeping the two states separate prevents a stale API shard from claiming that an
 * item is still absent after the user has imported it. The underlying library
 * index is memoised — see {@link libraryMembershipIndex}.
 *
 * A title match is accepted only when no identifier contradicts it. `titleNeedsYear`
 * also refuses one with a different year: an import must not mistake a new paper
 * for an old one that happens to share its title.
 */
export async function resolveLibraryMembership(
  libraryID: number,
  entries: ItemBaseInfo[],
  options: { titleNeedsYear?: boolean } = {},
): Promise<Map<ItemBaseInfo, Zotero.Item | undefined>> {
  const result = new Map<ItemBaseInfo, Zotero.Item | undefined>();
  const { byIdentity, byTitle } = await libraryMembershipIndex(libraryID);

  for (const entry of entries) {
    const keys = identityKeys(entry.identifiers);
    const title = normalTitle(entry.title || entry.text);
    const probe = { keys, year: yearOf(entry.year) };
    const match = edgeIdentities(entry)
      .map((identity) => byIdentity.get(identity))
      .find(Boolean) ||
      (title.length >= 12
        ? byTitle.get(title)?.find((known) => titleMatchAgrees(probe, known, options.titleNeedsYear))?.item
        : undefined);
    if (match) { entry._item = match; }
    result.set(entry, match);
  }
  return result;
}

export function toLiteratureCandidate(
  entry: ItemBaseInfo,
  libraryID: number,
  item?: Zotero.Item,
): LiteratureCandidate {
  return {
    identifiers: { ...(entry.identifiers || {}) },
    title: String(entry.title || entry.text || ""),
    authors: Array.isArray(entry.authors) ? [...entry.authors] : [],
    year: entry.year ? String(entry.year) : undefined,
    type: entry.type,
    text: entry.text,
    url: entry.url,
    primaryVenue: entry.primaryVenue,
    publicationLevel: entry.publicationLevel,
    abstract: entry.abstract,
    citationCount: typeof entry.citations === "number" ? entry.citations : undefined,
    influentialCitationCount: typeof entry.influentialCitationCount === "number"
      ? entry.influentialCitationCount
      : undefined,
    isInfluential: typeof entry.isInfluential === "boolean" ? entry.isInfluential : undefined,
    intents: Array.isArray(entry.intents) ? [...entry.intents] : undefined,
    contexts: Array.isArray(entry.contexts) ? [...entry.contexts] : undefined,
    sourceOrder: typeof entry.number === "number" ? entry.number : undefined,
    source: entry.source || entry.producedBy,
    membership: {
      inLibrary: Boolean(item),
      libraryID,
      itemID: item?.id,
    },
  };
}

/**
 * The narrow section needs a stable, explainable preview rather than a second
 * ranking model. Influential edges lead; global citation count breaks ties; the
 * source order is the final deterministic fallback.
 */
export function previewEntries(entries: ItemBaseInfo[], limit = 5): ItemBaseInfo[] {
  return [...entries]
    .sort((left, right) => {
      const influential = Number(Boolean(right.isInfluential)) - Number(Boolean(left.isInfluential));
      if (influential) { return influential; }
      const influentialCount = Number(right.influentialCitationCount || 0) -
        Number(left.influentialCitationCount || 0);
      if (influentialCount) { return influentialCount; }
      const citations = Number(right.citations || 0) - Number(left.citations || 0);
      if (citations) { return citations; }
      return Number(left.number || Number.MAX_SAFE_INTEGER) -
        Number(right.number || Number.MAX_SAFE_INTEGER);
    })
    .slice(0, limit);
}
