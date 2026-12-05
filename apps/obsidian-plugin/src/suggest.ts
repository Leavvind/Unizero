/**
 * `@` completion backed by the Zotero library.
 *
 * The query is free text (author, title, year, citekey fragment), including
 * spaces. Selecting a hit inserts a Markdown UniZero link, optionally continuing
 * into its attachment, heading or block in `targetSuggest`, as `[[` does. `-@`
 * inserts the same link with the render-only title `"nocite"`, which no index counts.
 *
 * Papers outside the library are not added from here. In a Zotero Raw or Canvas,
 * the paper's cached References that the query names and the library lacks are
 * listed, each opening its page in the browser (answered from cache: no provider is
 * asked); a last row searches Google Scholar. The user saves the paper from that
 * page, e.g. with the Zotero Connector, and `@` then finds it in the library.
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
import type { BridgeRelatedPaper, BridgeSuggestion } from "./bridge";
import type { PaperRef } from "./citation";
import { matchReferences, referenceMeta, referencePage, scholarSearchURL } from "./referenceRows";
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

type Suggestion = { kind: "switch"; to: "vault" | "zotero"; query: string }
  | { kind: "paper"; paper: BridgeSuggestion } | { kind: "note"; note: NoteIdentity }
  /** A Reference of the current paper outside the library; choosing it opens its page. */
  | { kind: "reference"; paper: BridgeRelatedPaper }
  /** Opens a Google Scholar search for the query. */
  | { kind: "web"; query: string };
/** Rows that act on a key press rather than taking `#`, `^`, Tab or Shift-Enter. */
const PLAIN_ROWS = new Set<Suggestion["kind"]>(["switch", "reference", "web"]);

/** References listed under the library hits. */
const REFERENCE_LIMIT = 5;
/** How long one paper's References are reused while typing, before Zotero is asked again. */
const REFERENCES_TTL_MS = 60_000;

/** How far a selection goes: finish the link, or stay inside it for what comes next. */
type Continue = "none" | "target" | "heading" | "block";

/** The suggester's list. Not public API, though Obsidian's own `[[` uses it the same way. */
interface Chooser { useSelectedItem(event: KeyboardEvent): boolean; getSelectedValue(): Suggestion | null }

export class CitationSuggest extends EditorSuggest<Suggestion> {
  private readonly library: LibrarySearch;
  /** The query whose results the popup shows, which lags behind fast typing. */
  private shownQuery?: string;
  /** The last paper whose References were read, reused for `REFERENCES_TTL_MS`. */
  private references?: { key: string; at: number; items: Promise<BridgeRelatedPaper[]> };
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
    const jump = jumpAt(context.query);
    if (jump) {
      // A key the scope could not see: an IME wrote `#` or `^` into the query instead.
      const selected = this.popupOpen && this.shownQuery === jump.query ? this.list.getSelectedValue() : null;
      const hit = await (selected && !PLAIN_ROWS.has(selected.kind) ? selected : this.hits(jump.query, context.file).then((hits) => hits[0]));
      // The `await` also leaves the editor update that called this, so editing is safe.
      if (hit && this.context === context) { void this.pick(hit, jump.next, context); }
      return [];
    }
    const hits = await this.hits(context.query, context.file);
    this.shownQuery = context.query;
    return hits;
  }
  private get list(): Chooser { return (this as unknown as { suggestions: Chooser }).suggestions; }
  /** Named apart from `isOpen`: the base constructor assigns that, so an accessor there would throw. */
  private get popupOpen(): boolean { return (this as unknown as { isOpen: boolean }).isOpen; }
  private async hits(text: string, file: TFile | null): Promise<Suggestion[]> {
    const source = /^(vault|zotero)(?:\s|$)/i.exec(text)?.[1].toLowerCase();
    const query = text.replace(/^(?:vault|zotero)\s*/i, "");
    const swap: Suggestion = { kind: "switch", to: source === "vault" ? "zotero" : "vault", query };
    const notes = (limit?: number) => this.plugin.identity.search(query, limit).map((note): Suggestion => ({ kind: "note", note }));
    // Last, so that a key always acts on the best hit rather than on this row.
    if (source === "vault") { return [...notes(), swap]; }
    const [found, cited] = await Promise.all([this.library.search(query), this.citedHere(file)]);
    const papers = found.map((paper): Suggestion => ({ kind: "paper", paper }));
    const references = matchReferences(query, cited, REFERENCE_LIMIT).map((paper): Suggestion => ({ kind: "reference", paper }));
    const web: Suggestion[] = query.trim().length >= 2 ? [{ kind: "web", query: query.trim() }] : [];
    // A plain `@` also lists the best Vault matches after the papers; `@zotero` does not.
    return [...papers, ...references, ...(source || !query ? [] : notes(MIXED_NOTE_LIMIT)), ...web, swap];
  }
  /**
   * The cached References of the paper whose Raw or Canvas `file` is, or none. Read
   * from Zotero's cache only: a paper whose References were never loaded lists none.
   */
  private citedHere(file: TFile | null): Promise<BridgeRelatedPaper[]> {
    const source = file && !isIndexedNote(file) ? this.plugin.externalIndex?.findPath(file.path) : undefined;
    if (source?.kind !== "zotero") { return Promise.resolve([]); }
    const paper: PaperRef = { libraryID: source.libraryID, itemKey: source.itemKey };
    const key = `${paper.libraryID}/${paper.itemKey}`, now = Date.now();
    const known = this.references;
    if (known && known.key === key && now - known.at < REFERENCES_TTL_MS) { return known.items; }
    const items = this.plugin.bridge.relations(paper, "references")
      .then((relations) => (relations.loaded ? relations.items : []), () => []);
    this.references = { key, at: now, items };
    return items;
  }
  renderSuggestion(suggestion: Suggestion, element: HTMLElement): void {
    if (suggestion.kind === "switch") { element.setText(`Search ${suggestion.to === "vault" ? "Vault documents" : "Zotero papers"} instead…`); return; }
    if (suggestion.kind === "web") { element.addClass("unizero-suggestion"); element.setText(`Search Google Scholar for “${suggestion.query}” ↗`); return; }
    if (suggestion.kind === "reference") {
      element.addClass("unizero-suggestion");
      element.createDiv({ cls: "unizero-suggestion__title", text: suggestion.paper.title });
      element.createDiv({ cls: "unizero-suggestion__meta", text: referenceMeta(suggestion.paper) });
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
    if (suggestion.kind === "reference" || suggestion.kind === "web") {
      // The typed query stays, so `@` finds the paper once it is saved to Zotero.
      this.close();
      window.open(suggestion.kind === "web" ? scholarSearchURL(suggestion.query) : referencePage(suggestion.paper), "_blank");
      return;
    }
    const context = this.context; if (!context) { return; }
    const key = "key" in event ? event.key : "";
    // `#` and `^` are shifted keys on most layouts, so they are checked first.
    void this.pick(suggestion, key === "#" ? "heading" : key === "^" ? "block" : event.shiftKey || key === "Tab" ? "target" : "none", context);
  }
  private async pick(suggestion: Suggestion, next: Continue, context: EditorSuggestContext): Promise<void> {
    if (suggestion.kind === "paper" || suggestion.kind === "note") { return this.insert(suggestion, next, context); }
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
