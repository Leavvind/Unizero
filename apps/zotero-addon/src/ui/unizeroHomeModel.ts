/**
 * Shared pieces of Uniconnection (docs/UNICONNECTION.md §4.1): how a paper, a Vault
 * note and a mention are described, a paper's one-line credit, search words, and the
 * `obsidian://unizero` URLs that open a mention in Obsidian. Pure.
 */

/** A library item as Uniconnection shows it. */
export interface PaperSummary {
  libraryID: number;
  itemKey: string;
  itemID: number;
  title: string;
  authors: string[];
  year?: string;
  type?: string;
}

export interface HomePaper extends PaperSummary {
  /** Epoch ms the item was added to Zotero. */
  dateAdded?: number;
  /** Epoch ms the item itself last changed in Zotero. */
  dateModified?: number;
  venue?: string;
}

/** An Obsidian Vault note that mentions papers, as the plugin reported it. */
export interface HomeNote {
  vaultID: string;
  vaultName: string;
  path: string;
  title: string;
  format: "md" | "canvas";
}

/** Where a mention is written: the citing paper's Raw or Canvas, or a Vault note. */
export type HomeMentionSource =
  | { purpose: "raw" | "canvas"; attachmentKey: string }
  | { purpose: "vault"; note: HomeNote };

/** One evidence unit in the citing paper's Raw or Canvas, or a Vault note, that mentions the cited paper. */
export type HomeMention = HomeMentionSource & {
  line: number;
  nodeId?: string;
  text: string;
  /** `zotero://open-pdf` links written in the same unit. */
  pdf: string[];
  /** Epoch ms the Raw, Canvas or note last changed. */
  time?: number;
};

function obsidianURL(params: Array<[string, string | undefined]>): string {
  return `obsidian://unizero?${params.filter((pair): pair is [string, string] => pair[1] !== undefined)
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join("&")}`;
}

/**
 * `obsidian://unizero?…` opening a Vault note at a line or Canvas card. The plugin
 * checks `vaultID` and that the path is a note in that Vault before opening it. The
 * Vault-relative path travels as `file`: Obsidian itself claims `path` as an absolute
 * filesystem path to pick the Vault, and fails with "Vault not found" on a relative one.
 */
export function obsidianNoteURL(note: HomeNote, line?: number, nodeId?: string): string {
  return obsidianURL([["vault", note.vaultName], ["vaultID", note.vaultID], ["file", note.path],
    ["line", line === undefined ? undefined : String(line)], ["node", nodeId || undefined]]);
}

/**
 * `obsidian://unizero?…` opening a paper's Zotero Canvas in Obsidian at a card, or its
 * Raw at a line. It names the file by its Zotero identity only (the paper and the
 * attachment key); the plugin asks the bridge for the path, as it does for every Zotero
 * file. `vault` picks the Obsidian Vault that runs the plugin, when one has reported in.
 */
export function obsidianSourceURL(
  ref: { libraryID: number; itemKey: string; attachmentKey: string; purpose: "raw" | "canvas" },
  position: { line?: number; nodeId?: string } = {},
  vaultName?: string,
): string {
  const at: Array<[string, string | undefined]> = ref.purpose === "canvas"
    ? [["node", position.nodeId || undefined]]
    : [["line", position.line === undefined ? undefined : String(position.line)]];
  return obsidianURL([["vault", vaultName], ["libraryID", String(ref.libraryID)], ["itemKey", ref.itemKey],
    [ref.purpose, ref.attachmentKey], ...at]);
}

/** `Smith`, `Smith & Lee`, `Smith et al.` from full author names. */
export function shortAuthors(authors: string[]): string {
  const surname = (name: string) => name.trim().split(/\s+/).pop() || "";
  const names = authors.filter((name) => name.trim());
  if (!names.length) { return ""; }
  if (names.length === 1) { return surname(names[0]); }
  if (names.length === 2) { return `${surname(names[0])} & ${surname(names[1])}`; }
  return `${surname(names[0])} et al.`;
}

/** A paper's one-line credit: `Smith et al. (2014)`. */
export function paperCredit(paper?: { authors: string[]; year?: string }): string {
  if (!paper) { return ""; }
  const authors = shortAuthors(paper.authors);
  if (authors && paper.year) { return `${authors} (${paper.year})`; }
  return authors || paper.year || "";
}

const CONNECTORS = new Set(["and", "&", "et", "al", "al.", "和", "与", "及"]);

/**
 * Search words of a query. Name connectors are dropped, since they are only
 * display glue and never appear in a row's own text; a query made of nothing
 * else (`al`) is kept as typed.
 */
export function searchTokens(query: string): string[] {
  const tokens = query.toLowerCase().split(/[\s,，;；]+/).filter(Boolean);
  const words = tokens.filter((token) => !CONNECTORS.has(token));
  return words.length ? words : tokens;
}
