/**
 * `@` completion backed by the Zotero library.
 *
 * The query is free text (author, title, year, citekey fragment), including
 * spaces. Selecting a hit inserts a Markdown UniZero link, optionally continuing
 * into its attachment, heading or block in `targetSuggest`, as `[[` does. `-@`
 * inserts the same link with the render-only title `"nocite"`, which no index counts.
 *
 * A "Search online" row asks Zotero's providers once, only when chosen
 * (`GET /discover`); a found paper outside the library is added through
 * `POST /items` after the user confirms, then linked like any other paper.
 *
 * `EditorSuggest` is public Obsidian API and works in every Markdown editor.
 */

import {
  EditorSuggest,
  Notice,
  type App,
  type Editor,
  type EditorPosition,
  type EditorSuggestContext,
  type EditorSuggestTriggerInfo,
  type TFile,
} from "obsidian";
import { citationPrefixAt, citationText, linkDestinationAt } from "./citation";
import { BridgeError, type BridgeDiscoveredPaper, type BridgeSuggestion, type ImportDestination } from "./bridge";
import { confirmImport, type SuggestedDestination } from "./importModal";
import { defaultDestination, destinationOptions, discoveredMeta, onlineRowLabel, type DestinationOption } from "./onlineImport";
import { isIndexedNote } from "./vaultIndex";
import type UnizeroPlugin from "./main";
import type { NoteIdentity } from "./vaultIdentity";
import { markdownLabel, markdownLink, NOCITE_SUFFIX, paperLabel, serializeLinkTarget, type LinkTarget } from "./linkTarget";
import { jumpAt } from "./linkCompletion";
import { openSuggestions } from "./targetSuggest";

const SUGGEST_LIMIT = 20;
/**
 * Quiet time before a query goes to Zotero. Its HTTP server is single-threaded,
 * and every keystroke of `@acemoglu` would otherwise be a full-library search.
 */
const SUGGEST_DEBOUNCE_MS = 150;

/**
 * Free-text library search, debounced: a call superseded within the quiet period
 * resolves with the newer query's results rather than sending its own request.
 */
export class LibrarySearch {
  /** Calls waiting for the current quiet period; all get the latest query's result. */
  private waiting: ((suggestions: BridgeSuggestion[]) => void)[] = [];
  private timer?: number;

  constructor(private readonly plugin: UnizeroPlugin) {
    plugin.register(() => { window.clearTimeout(this.timer); for (const done of this.waiting) { done([]); } this.waiting = []; });
  }

  search(query: string): Promise<BridgeSuggestion[]> {
    return new Promise((resolve) => {
      this.waiting.push(resolve);
      window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => {
        const batch = this.waiting;
        this.waiting = [];
        this.timer = undefined;
        void this.request(query).then((suggestions) => {
          for (const done of batch) { done(suggestions); }
        });
      }, SUGGEST_DEBOUNCE_MS);
    });
  }

  private async request(query: string): Promise<BridgeSuggestion[]> {
    try {
      return await this.plugin.bridge.suggest(query, SUGGEST_LIMIT);
    } catch {
      // A closed popup is the right answer when Zotero is not running; opening
      // a link reports the failure with room to explain it, a suggester cannot.
      return [];
    }
  }
}

/** Title, then authors, year and citekey on one line. */
export function renderSuggestion(suggestion: BridgeSuggestion, element: HTMLElement): void {
  element.addClass("unizero-suggestion");
  element.createDiv({ cls: "unizero-suggestion__title", text: suggestion.title });

  const handle = `@${suggestion.libraryID}/${suggestion.itemKey}`;
  const meta = [
    suggestion.authors.slice(0, 3).join(", ") +
      (suggestion.authors.length > 3 ? " et al." : ""),
    suggestion.year,
    suggestion.citekey,
  ].filter(Boolean).join(" · ");
  element.createDiv({ cls: "unizero-suggestion__meta", text: meta || handle });
  element.title = handle;
}

/** Vault notes a plain `@` lists after the papers. */
const MIXED_NOTE_LIMIT = 5;

/** Results asked of `GET /discover` at once. */
const ONLINE_LIMIT = 10;

type Suggestion = { kind: "switch"; to: "vault" | "zotero"; query: string }
  | { kind: "paper"; paper: BridgeSuggestion } | { kind: "note"; note: NoteIdentity }
  /** Starts one online search for the query; only choosing it reaches the providers. */
  | { kind: "online"; query: string }
  /** `target` is where the search found import destinations, reused when this row is picked. */
  | { kind: "found"; paper: BridgeDiscoveredPaper; target?: ImportTarget }
  /** A line that only informs: searching, no results, or why the search failed. */
  | { kind: "status"; text: string };
/** Rows that act on a key press rather than taking `#`, `^`, Tab or Shift-Enter. */
const PLAIN_ROWS = new Set<Suggestion["kind"]>(["switch", "online", "status"]);

/** Where `@` online import files a paper, and the library whose membership results show. */
interface ImportTarget {
  libraryID?: number;
  destinations: DestinationOption[];
  initial?: ImportDestination;
  suggested?: SuggestedDestination;
}

function onlineFailure(error: unknown, query: string): string {
  if (error instanceof BridgeError && error.status === 404) {
    return "This Zotero add-on cannot search online; update UniZero in Zotero.";
  }
  if (error instanceof BridgeError && error.status === 0) { return "Zotero is not reachable."; }
  return `Online search for “${query}” failed: ${(error as Error)?.message || error}`;
}
/** How far a selection goes: finish the link, or stay inside it for what comes next. */
type Continue = "none" | "target" | "heading" | "block";

/** The suggester's list. Not public API, though Obsidian's own `[[` uses it the same way. */
interface Chooser { useSelectedItem(event: KeyboardEvent): boolean; getSelectedValue(): Suggestion | null }

export class CitationSuggest extends EditorSuggest<Suggestion> {
  private readonly library: LibrarySearch;
  /** The query whose results the popup shows, which lags behind fast typing. */
  private shownQuery?: string;
  /** Online results for one `@` span and query; any edit of the query drops them. */
  private online?: { editor: Editor; line: number; ch: number; query: string; rows: Suggestion[] };
  private onlineGeneration = 0;
  constructor(app: App, private readonly plugin: UnizeroPlugin) {
    super(app); this.library = new LibrarySearch(plugin);
    this.setInstructions([{ command: "↵", purpose: "select" }, { command: "tab", purpose: "choose" }, { command: "#", purpose: "heading" }, { command: "^", purpose: "block" }]);
    // The default list binds only an unmodified Enter.
    const choose = (event: KeyboardEvent) => {
      const list = this.list;
      const kind = list.getSelectedValue()?.kind;
      if (event.isComposing || (kind && PLAIN_ROWS.has(kind))) { return; }
      return list.useSelectedItem(event) ? false : undefined;
    };
    this.scope.register(["Shift"], "Enter", choose);
    this.scope.register([], "Tab", choose);
    this.scope.register(null, "#", choose);
    this.scope.register(null, "^", choose);
  }
  onTrigger(cursor: EditorPosition, editor: Editor, _file: TFile | null): EditorSuggestTriggerInfo | null {
    const prefix = citationPrefixAt(editor.getLine(cursor.line), cursor.ch);
    return prefix ? { start: { line: cursor.line, ch: prefix.start }, end: cursor, query: prefix.query } : null;
  }
  async getSuggestions(context: EditorSuggestContext): Promise<Suggestion[]> {
    const online = this.onlineRows(context);
    if (online) { this.shownQuery = context.query; return online; }
    const jump = jumpAt(context.query);
    if (jump) {
      // A key the scope could not see: an IME wrote `#` or `^` into the query instead.
      const selected = this.popupOpen && this.shownQuery === jump.query ? this.list.getSelectedValue() : null;
      const hit = await (selected && !PLAIN_ROWS.has(selected.kind) ? selected : this.hits(jump.query).then((hits) => hits[0]));
      // The `await` also leaves the editor update that called this, so editing is safe.
      if (hit && this.context === context) { void this.pick(hit, jump.next, context); }
      return [];
    }
    const hits = await this.hits(context.query);
    this.shownQuery = context.query;
    return hits;
  }
  /** The online rows for this exact span and query, or none; a changed query clears them. */
  private onlineRows(context: EditorSuggestContext): Suggestion[] | undefined {
    const online = this.online;
    if (!online) { return; }
    if (online.editor === context.editor && online.line === context.start.line && online.ch === context.start.ch
      && online.query === context.query) { return online.rows; }
    this.online = undefined;
    this.onlineGeneration += 1;
    return;
  }
  private get list(): Chooser { return (this as unknown as { suggestions: Chooser }).suggestions; }
  /** Named apart from `isOpen`: the base constructor assigns that, so an accessor there would throw. */
  private get popupOpen(): boolean { return (this as unknown as { isOpen: boolean }).isOpen; }
  private async hits(text: string): Promise<Suggestion[]> {
    const source = /^(vault|zotero)(?:\s|$)/i.exec(text)?.[1].toLowerCase();
    const query = text.replace(/^(?:vault|zotero)\s*/i, "");
    const swap: Suggestion = { kind: "switch", to: source === "vault" ? "zotero" : "vault", query };
    const notes = (limit?: number) => this.plugin.identity.search(query, limit).map((note): Suggestion => ({ kind: "note", note }));
    // Last, so that a key always acts on the best hit rather than on this row.
    if (source === "vault") { return [...notes(), swap]; }
    const papers = (await this.library.search(query)).map((paper): Suggestion => ({ kind: "paper", paper }));
    // A plain `@` also lists the best Vault matches after the papers; `@zotero` does not.
    const online: Suggestion[] = query.trim().length >= 2 ? [{ kind: "online", query: query.trim() }] : [];
    return [...papers, ...(source || !query ? [] : notes(MIXED_NOTE_LIMIT)), ...online, swap];
  }
  renderSuggestion(suggestion: Suggestion, element: HTMLElement): void {
    if (suggestion.kind === "switch") { element.setText(`Search ${suggestion.to === "vault" ? "Vault documents" : "Zotero papers"} instead…`); return; }
    if (suggestion.kind === "online") { element.addClass("unizero-suggestion"); element.setText(onlineRowLabel(suggestion.query)); return; }
    if (suggestion.kind === "status") { element.addClass("unizero-suggestion__meta"); element.setText(suggestion.text); return; }
    if (suggestion.kind === "found") {
      element.addClass("unizero-suggestion");
      element.createDiv({ cls: "unizero-suggestion__title", text: suggestion.paper.title });
      element.createDiv({ cls: "unizero-suggestion__meta", text: discoveredMeta(suggestion.paper) });
      return;
    }
    if (suggestion.kind === "paper") { renderSuggestion(suggestion.paper, element); }
    else { element.createDiv({ text: suggestion.note.title }); element.createDiv({ cls: "unizero-suggestion__meta", text: `Vault · ${suggestion.note.path} · ${suggestion.note.uid || "no UID"}` }); }
  }
  selectSuggestion(suggestion: Suggestion, event: MouseEvent | KeyboardEvent): void {
    if (suggestion.kind === "switch") {
      const context = this.context; if (!context) { return; }
      const trigger = this.nociteAt(context.editor, context.start) ? "-@" : "@";
      context.editor.replaceRange(`${trigger}${suggestion.to} ${suggestion.query}`, context.start, context.end); return;
    }
    if (suggestion.kind === "online") { void this.searchOnline(suggestion.query); return; }
    const context = this.context; if (!context) { return; }
    const key = "key" in event ? event.key : "";
    // `#` and `^` are shifted keys on most layouts, so they are checked first.
    void this.pick(suggestion, key === "#" ? "heading" : key === "^" ? "block" : event.shiftKey || key === "Tab" ? "target" : "none", context);
  }
  private async pick(suggestion: Suggestion, next: Continue, context: EditorSuggestContext): Promise<void> {
    if (suggestion.kind === "paper" || suggestion.kind === "note") { return this.insert(suggestion, next, context); }
    if (suggestion.kind === "found") { return this.importFound(suggestion.paper, next, context, suggestion.target); }
  }
  /** One `GET /discover` for the query, shown in place of the local results. */
  private async searchOnline(query: string): Promise<void> {
    const context = this.context; if (!context) { return; }
    const { editor, file, start } = context;
    const generation = ++this.onlineGeneration;
    const show = (rows: Suggestion[]) => {
      this.online = { editor, line: start.line, ch: start.ch, query: context.query, rows };
      openSuggestions(this.app, editor, file);
    };
    show([{ kind: "status", text: "Searching online…" }]);
    let rows: Suggestion[];
    try {
      const target = await this.importTarget(file);
      const result = await this.plugin.bridge.discover(query, { libraryID: target.libraryID, limit: ONLINE_LIMIT });
      rows = result.items.length
        ? result.items.map((paper): Suggestion => ({ kind: "found", paper, target }))
        : [{ kind: "status", text: `No online results for “${query}”.` }];
    } catch (error) {
      rows = [{ kind: "status", text: onlineFailure(error, query) }];
    }
    // The query changed, or the popup was dismissed, while the providers answered.
    if (generation !== this.onlineGeneration) { return; }
    if (!this.popupOpen) { this.online = undefined; return; }
    show(rows);
  }
  /**
   * Destinations for an import from this file. In a Zotero Raw or Canvas the
   * paper it belongs to comes first; elsewhere the saved default. Zotero's list
   * may be unavailable, in which case only those two remain.
   */
  private async importTarget(file: TFile | null): Promise<ImportTarget> {
    const settings = this.plugin.settings;
    const source = file && !isIndexedNote(file) ? this.plugin.externalIndex?.findPath(file.path) : undefined;
    const suggested = source?.kind === "zotero"
      ? { label: `With “${source.itemTitle}” (its collections)`, destination: { libraryID: source.libraryID, besideItemKey: source.itemKey } }
      : undefined;
    const destinations = await this.plugin.bridge.collections().then(destinationOptions, () => []);
    const saved = settings.importLibraryID === null ? undefined
      : { libraryID: settings.importLibraryID, collectionKey: settings.importCollectionKey || undefined };
    const initial = defaultDestination(settings, destinations) || saved;
    return { libraryID: suggested?.destination.libraryID ?? initial?.libraryID, destinations, initial, suggested };
  }
  /** Links a found paper, first adding it to Zotero after the user confirms. */
  private async importFound(paper: BridgeDiscoveredPaper, next: Continue, context: EditorSuggestContext, known?: ImportTarget): Promise<void> {
    if (paper.inLibrary && paper.libraryID !== undefined && paper.itemKey) {
      return this.insert({ kind: "paper", paper: { citekey: "", libraryID: paper.libraryID, itemKey: paper.itemKey, title: paper.title, authors: paper.authors, year: paper.year } }, next, context);
    }
    if (!paper.importable) {
      new Notice("This result has no DOI, arXiv ID or Semantic Scholar ID, so Zotero cannot add it."); return;
    }
    const { editor, start, end, file } = context;
    const typed = editor.getRange(start, end);
    this.close();
    try {
      // The search already listed the destinations; ask Zotero again only when it could not.
      const target = known?.destinations.length ? known : await this.importTarget(file);
      if (!target.destinations.length && !target.initial && !target.suggested) {
        new Notice("Zotero lists no library to add the paper to."); return;
      }
      const attachments = this.plugin.settings.importAttachments;
      const destination = await confirmImport(this.app, paper, { ...target, attachments });
      if (!destination) { return; }
      const progress = new Notice("Adding the paper to Zotero…", 0);
      let imported;
      try { imported = await this.plugin.bridge.importPaper(paper, destination, { attachments }); }
      finally { progress.hide(); }
      if (editor.getRange(start, end) !== typed) {
        new Notice(`Added “${imported.title}” to Zotero, but the text changed meanwhile; insert the link again.`); return;
      }
      new Notice(imported.created ? `Added “${imported.title}” to Zotero.` : `“${imported.title}” was already in Zotero; linked to it.`);
      await this.insert({ kind: "paper", paper: { citekey: "", libraryID: imported.libraryID, itemKey: imported.itemKey, title: imported.title || paper.title, authors: paper.authors, year: paper.year } }, next, context);
    } catch (error) { this.plugin.reportError(error); }
  }
  /** Whether the query being completed was opened with `-@`: its span then starts at the `-`. */
  private nociteAt(editor: Editor, start: EditorPosition): boolean {
    return editor.getLine(start.line).charAt(start.ch) === "-";
  }
  /** Inserts the chosen link; for a note without a UID it first asks for one. */
  private async insert(suggestion: Extract<Suggestion, { kind: "paper" | "note" }>, next: Continue, context: EditorSuggestContext): Promise<void> {
    try {
      let target: LinkTarget, label: string;
      const { editor, file, start, end } = context;
      const nocite = this.nociteAt(editor, start), title = nocite ? NOCITE_SUFFIX : "";
      this.close();
      if (suggestion.kind === "paper") {
        target = { kind: "paper", libraryID: suggestion.paper.libraryID, itemKey: suggestion.paper.itemKey, action: "detail" };
        label = paperLabel(suggestion.paper);
      } else {
        const note = suggestion.note, typed = editor.getRange(start, end);
        let uid = note.uid;
        if (uid) {
          const result = this.plugin.identity.resolve(this.plugin.settings.vaultID, uid);
          if (result.status === "conflict") { new Notice(`UID conflict: ${result.notes.map((n) => n.path).join(", ")}`); return; }
        } else {
          // A note without a UID cannot be a stable target; give it a generated one.
          uid = await this.plugin.uidForLinking(note.path);
          if (!uid) { return; }
          // Assigning reads changed files first; insert only if the typed query is still in place.
          if (editor.getRange(start, end) !== typed) { new Notice("The text changed while the UID was being assigned; insert the link again."); return; }
        }
        target = { kind: "note", vaultID: this.plugin.settings.vaultID, uid }; label = note.title;
      }
      const raw = target.kind === "paper" && next !== "target" && next !== "none" ? ".md" : "";
      const fragment = next === "heading" ? "#" : next === "block" ? "#^" : "";
      const destination = linkDestinationAt(editor.getLine(start.line), start.ch, end.ch);
      if (destination && destination.emptyLabelAt === undefined) {
        // `[label](@query)`: the label is the user's; write only the URL.
        const uri = `${serializeLinkTarget(target)}${raw}${fragment}`;
        editor.replaceRange(uri + title, start, end);
        editor.setCursor({ line: start.line, ch: start.ch + uri.length + (next === "none" ? title.length + 1 : 0) });
        if (next !== "none") { openSuggestions(this.app, editor, file); }
        return;
      }
      // `[](@query)` is replaced whole, label included.
      const from = destination ? { line: start.line, ch: destination.emptyLabelAt! } : start;
      const to = destination ? { line: end.line, ch: end.ch + 1 } : end;
      if (next === "none") { editor.replaceRange(markdownLink(label, target, nocite), from, to); return; }
      const head = `${markdownLabel(label)}(${serializeLinkTarget(target)}${raw}${fragment}`;
      editor.replaceRange(`${head}${title})`, from, to);
      editor.setCursor({ line: from.line, ch: from.ch + head.length });
      openSuggestions(this.app, editor, file);
    } catch (error) { this.plugin.reportError(error); }
  }
}
