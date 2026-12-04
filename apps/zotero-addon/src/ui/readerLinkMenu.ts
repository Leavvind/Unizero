/**
 * `Link to…` in the reader's annotation context menu (docs/UNICONNECTION.md §8). Choosing
 * it opens UniZero's own menu at the same place, offering the papers the highlights'
 * own author–year citations name (never the paper itself), so the selected
 * highlights of paper X are staged for those Cards of X's Canvas, which the Obsidian
 * plugin writes. Citations naming a Reference outside the library open its page;
 * `Another paper…` opens a picker.
 *
 * The reader's own menu only gets that one entry: nothing is looked up when a highlight
 * is right-clicked, only once `Link to…` is chosen. (Zotero's reader menu also takes
 * nested `groups`, but Zotero never uses them and plugin submenus did not open.)
 *
 * The listener is process-wide: registered once, under the add-on's plugin ID so
 * Zotero also drops it if the add-on goes away uncleanly, and removed on shutdown with
 * any menu of ours still open. Everything read is local — the paper's cached References
 * and a last-name search of the library (src/zotero/citationCandidates.ts) — never a
 * provider.
 */

import { config } from "../../package.json";
import { StagingError } from "../modules/canvasStaging";
import { uniConnection } from "../modules/uniConnection";
import {
  paperOfAttachment,
  quotableAnnotations,
  stageHighlights,
  StagingRefused,
} from "../zotero/highlightStaging";
import {
  clearCitationCandidates,
  prepareCitationCandidates,
  resolveCitations,
  watchCitationCandidates,
} from "../zotero/citationCandidates";
import { libraryHit, searchLibrary } from "../zotero/librarySearch";
import { linkMenu, linkMenuTitle, type LinkMenuEntry } from "./linkMenuModel";
import {
  moveSelection,
  paperCredit,
  pickerRows,
  type PickerPaper,
  type PickerRow,
  type ReferenceState,
  type SearchState,
} from "./linkPickerModel";
import { showError, showSuccess } from "./progress";

type MenuEvent = _ZoteroTypes.Reader.EventParams<"createAnnotationContextMenu">;
type ReaderInstance = MenuEvent["reader"];

/** The reader internals our menu is placed with, as Zotero places its own context menus. */
interface ReaderHost {
  _window?: ChromeWindow;
  _iframe?: Element;
  _popupset?: Element;
}

type ChromeWindow = Window & {
  windowUtils?: { toScreenRectInCSSUnits(x: number, y: number, width: number, height: number): DOMRect };
};

interface MenuPopup extends Element {
  openPopupAtScreen(x: number, y: number, isContextMenu: boolean): void;
  openPopup(anchor: Element | null, position: string, x: number, y: number, isContextMenu: boolean): void;
  hidePopup(): void;
}

const xul = (doc: Document, tag: string) => (doc as Document & { createXULElement(tag: string): Element }).createXULElement(tag);

const SEARCH_LIMIT = 20;
const SEARCH_DELAY = 200;

let menuListener: ((event: MenuEvent) => void) | undefined;
const openMenus = new Set<MenuPopup>();

export function registerReaderLinkMenu(): void {
  if (menuListener) { return; }
  const reader = Zotero.Reader as unknown as Partial<_ZoteroTypes.Reader>;
  if (typeof reader.registerEventListener !== "function") { return; }
  menuListener = (event) => addMenuEntry(event);
  watchCitationCandidates();
  reader.registerEventListener("createAnnotationContextMenu", menuListener, config.addonID);
}

export function unregisterReaderLinkMenu(): void {
  const reader = Zotero.Reader as unknown as Partial<_ZoteroTypes.Reader>;
  if (menuListener) {
    try {
      reader.unregisterEventListener?.("createAnnotationContextMenu", menuListener as never);
    } catch (error) {
      ztoolkit.log("[reader-link] could not remove the annotation menu listener", error);
    }
  }
  menuListener = undefined;
  for (const popup of [...openMenus]) {
    try {
      popup.hidePopup();
    } catch {
      // Its window may be gone already.
    }
    popup.remove();
  }
  openMenus.clear();
  clearCitationCandidates();
}

function readerAttachment(reader: ReaderInstance): Zotero.Item | undefined {
  const known = (reader as { _item?: Zotero.Item })._item;
  if (known) { return known; }
  const item = Zotero.Items.get(reader.itemID as number) as Zotero.Item | false;
  return item || undefined;
}

const annotationTexts = (annotations: readonly Zotero.Item[]) =>
  annotations.map((annotation) => String(annotation.annotationText || ""));

function addMenuEntry({ reader, params, append }: MenuEvent): void {
  try {
    const attachment = readerAttachment(reader);
    const source = paperOfAttachment(attachment);
    if (!attachment || !source) { return; }
    const keys = [...(params.ids || [])];
    const count = quotableAnnotations(attachment, keys).length;
    if (!count) { return; }
    const host = (reader as ReaderHost)._window || Zotero.getMainWindow();
    const at = { x: Number(params.x) || 0, y: Number(params.y) || 0 };
    // Act in a later task of the main window, after the reader's menu has closed:
    // opening a window straight from its command crashed Zotero 11 (a native null
    // dereference) until the command was deferred.
    append({
      label: linkMenuTitle(count),
      onCommand: () => { host?.setTimeout(() => { void openLinkMenu(reader, attachment, source, keys, at); }, 0); },
    } as never);
  } catch (error) {
    // A failure here must not take the reader's own menu down with it.
    ztoolkit.log("[reader-link] annotation menu", error);
  }
}

/** Find what the highlights cite, then offer it in our own menu where the reader's was. */
async function openLinkMenu(
  reader: ReaderInstance,
  attachment: Zotero.Item,
  source: Zotero.Item,
  keys: string[],
  at: { x: number; y: number },
): Promise<void> {
  try {
    const annotations = quotableAnnotations(attachment, keys);
    if (!annotations.length) { return; }
    const texts = annotationTexts(annotations);
    await prepareCitationCandidates(source, texts);
    const entries = linkMenu(pickerPaper(source), resolveCitations(source, texts.join("\n")));
    showMenu(reader as ReaderHost, at, entries, (entry) => {
      switch (entry.kind) {
        case "paper":
          void linkTo(attachment, source, keys, [entry.paper]);
          break;
        case "all":
          void linkTo(attachment, source, keys, entry.papers);
          break;
        case "open":
          Zotero.launchURL(entry.url);
          break;
        case "search":
          void searchAndLink(attachment, source, keys);
          break;
        case "note":
          break;
      }
    });
  } catch (error) {
    reportFailure(error);
  }
}

/** A XUL menu at `at` (relative to the reader's iframe), placed the way Zotero places the reader's own. */
function showMenu(reader: ReaderHost, at: { x: number; y: number }, entries: LinkMenuEntry[], choose: (entry: LinkMenuEntry) => void): void {
  const win: ChromeWindow | undefined = reader._window || Zotero.getMainWindow();
  const doc = win?.document;
  if (!win || !doc) { return; }
  const popup = xul(doc, "menupopup") as MenuPopup;
  (reader._popupset || doc.querySelector("popupset") || doc.documentElement)?.appendChild(popup);
  openMenus.add(popup);
  popup.addEventListener("popuphidden", (event: Event) => {
    if (event.target !== popup) { return; }
    openMenus.delete(popup);
    popup.remove();
  });
  for (const entry of entries) {
    if (entry.kind === "search" && popup.childElementCount) {
      popup.appendChild(xul(doc, "menuseparator"));
    }
    const item = xul(doc, "menuitem");
    item.setAttribute("label", entry.label);
    if (entry.kind === "note") {
      item.setAttribute("disabled", "true");
    } else {
      // Deferred like the reader's own entry: see addMenuEntry.
      item.addEventListener("command", () => { win.setTimeout(() => choose(entry), 0); });
    }
    popup.appendChild(item);
  }
  const frame = reader._iframe?.getBoundingClientRect();
  if (frame && win.windowUtils) {
    const screen = win.windowUtils.toScreenRectInCSSUnits(frame.x + at.x, frame.y + at.y, 0, 0);
    popup.openPopupAtScreen(screen.x, screen.y, true);
  } else {
    popup.openPopup(null, "", at.x, at.y, true);
  }
}

async function searchAndLink(attachment: Zotero.Item, source: Zotero.Item, keys: string[]): Promise<void> {
  try {
    const picked = await pickPaper(source);
    if (picked) { await linkTo(attachment, source, keys, [picked]); }
  } catch (error) {
    reportFailure(error);
  }
}

/** Stage the highlights for each target's Card in the source paper's Canvas. */
async function linkTo(attachment: Zotero.Item, source: Zotero.Item, keys: string[], targets: PickerPaper[]): Promise<void> {
  try {
    // Read again: the highlights may have changed since the menu opened.
    const annotations = quotableAnnotations(attachment, keys);
    const items: Zotero.Item[] = [];
    const cards: string[] = [];
    for (const picked of targets) {
      const target = Zotero.Items.getByLibraryAndKey(picked.libraryID, picked.itemKey) as Zotero.Item | false;
      if (!target || target.deleted || !target.isRegularItem()) {
        showError(`${paperCredit(picked)} is no longer in the library.`);
        continue;
      }
      items.push(target);
      cards.push(target.id === source.id ? "its Key Card" : `the Card of ${paperCredit(picked)}`);
    }
    if (!items.length) { return; }
    const { canvasCreated, staged } = await stageHighlights(source, items, annotations);
    const where = cards.length > 2 ? `${cards.length} Cards` : cards.join(" and ");
    showSuccess(`${staged === 1 ? "Highlight" : `${staged} highlights`} staged for ${where} in this paper's Canvas`
      + `${canvasCreated ? " (Canvas created)" : ""}; Obsidian adds ${staged === 1 ? "it" : "them"} while the UniZero plugin runs.`);
  } catch (error) {
    reportFailure(error);
  }
}

function reportFailure(error: unknown): void {
  if (error instanceof StagingRefused || error instanceof StagingError) {
    showError(error.message);
    return;
  }
  ztoolkit.log("[reader-link] staging failed", error);
  Zotero.logError(error as Error);
  showError(`Could not stage the highlight: ${(error as Error)?.message || error}`);
}

function pickerPaper(item: Zotero.Item): PickerPaper {
  const hit = libraryHit(item);
  return { libraryID: hit.libraryID, itemKey: hit.itemKey, title: hit.title, authors: hit.authors, ...(hit.year ? { year: hit.year } : {}) };
}

/** Library papers among the paper's cached References; never fetches. */
async function citedPapers(source: Zotero.Item): Promise<ReferenceState> {
  const { loaded, cited } = await uniConnection.libraryReferences(source);
  const papers: PickerPaper[] = [];
  for (const scoped of cited) {
    const split = scoped.indexOf(":");
    const item = Zotero.Items.getByLibraryAndKey(Number(scoped.slice(0, split)), scoped.slice(split + 1)) as Zotero.Item | false;
    if (item && !item.deleted && item.isRegularItem()) { papers.push(pickerPaper(item)); }
  }
  return { status: "ready", loaded, papers };
}

/** The picker dialog; resolves with the chosen paper, or undefined when it was closed. */
function pickPaper(source: Zotero.Item): Promise<PickerPaper | undefined> {
  const thisPaper = pickerPaper(source);
  let references: ReferenceState = { status: "loading" };
  let search: SearchState = { status: "idle" };
  let query = "";
  let rows: PickerRow[] = [];
  let selected = -1;
  let chosen: PickerPaper | undefined;
  let searchTimer: number | undefined;
  let searchGeneration = 0;
  let closed = false;

  const dialogData: Record<string, any> = {};
  const dialog = new ztoolkit.Dialog(1, 1)
    .addCell(0, 0, {
      tag: "div",
      namespace: "html",
      styles: { display: "flex", flexDirection: "column", gap: "8px", width: "520px", height: "380px" },
      children: [
        {
          tag: "div",
          namespace: "html",
          properties: { textContent: `Link to a paper. The highlight goes into that paper's Card in the Canvas of ${paperCredit(thisPaper)}.` },
          styles: { fontSize: "0.95em" },
        },
        {
          tag: "input",
          namespace: "html",
          id: "unizero-link-search",
          attributes: { type: "search", placeholder: "Search this library by title, author, or year", "aria-controls": "unizero-link-list" },
          styles: { padding: "4px 6px" },
        },
        {
          tag: "div",
          namespace: "html",
          id: "unizero-link-list",
          attributes: { role: "listbox", "aria-label": "Papers" },
          styles: { flex: "1", overflowY: "auto", border: "1px solid GrayText", borderRadius: "4px" },
        },
      ],
    }, true)
    .addButton("Link", "unizero-link-ok", { callback: () => { chosen = selectedPaper(); } })
    .addButton("Cancel", "unizero-link-cancel")
    .setDialogData(dialogData);

  const selectedPaper = (): PickerPaper | undefined => {
    const row = rows[selected];
    return row?.kind === "paper" ? row.paper : undefined;
  };

  const render = () => {
    const win = dialog.window;
    const list = win?.document.getElementById("unizero-link-list");
    if (!win || closed || !list) { return; }
    const previous = selectedPaper();
    rows = pickerRows(thisPaper, references, query, search);
    selected = previous
      ? rows.findIndex((row) => row.kind === "paper" && row.paper.libraryID === previous.libraryID && row.paper.itemKey === previous.itemKey)
      : -1;
    if (selected < 0) { selected = moveSelection(rows, -1, 1); }
    const doc = win.document;
    list.replaceChildren(...rows.map((row, index) => {
      const element = doc.createElement("div");
      if (row.kind === "heading") {
        element.textContent = row.text;
        Object.assign(element.style, { padding: "6px 8px 2px", fontWeight: "600", fontSize: "0.85em", opacity: "0.75" });
        return element;
      }
      if (row.kind === "note") {
        element.textContent = row.text;
        Object.assign(element.style, { padding: "2px 8px 6px", fontSize: "0.85em", opacity: "0.65" });
        return element;
      }
      element.setAttribute("role", "option");
      element.setAttribute("aria-selected", String(index === selected));
      const primary = doc.createElement("div"), secondary = doc.createElement("div");
      primary.textContent = row.primary;
      secondary.textContent = row.secondary;
      Object.assign(primary.style, { fontWeight: row.isKey ? "600" : "normal", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" });
      Object.assign(secondary.style, { fontSize: "0.85em", opacity: "0.75", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" });
      element.append(primary, secondary);
      Object.assign(element.style, {
        padding: "4px 8px", cursor: "default",
        background: index === selected ? "SelectedItem" : "transparent",
        color: index === selected ? "SelectedItemText" : "inherit",
      });
      element.addEventListener("click", () => { selected = index; render(); });
      element.addEventListener("dblclick", () => { selected = index; choose(); });
      return element;
    }));
    list.children[selected]?.scrollIntoView({ block: "nearest" });
  };

  const choose = () => {
    chosen = selectedPaper();
    if (chosen) { dialog.window?.close(); }
  };

  const runSearch = () => {
    const generation = ++searchGeneration;
    const text = query.trim();
    if (!text) { search = { status: "idle" }; render(); return; }
    search = { status: "searching" };
    render();
    dialog.window?.clearTimeout(searchTimer);
    searchTimer = dialog.window?.setTimeout(() => {
      void searchLibrary(source.libraryID, text, SEARCH_LIMIT).then((hits) => {
        if (generation !== searchGeneration || closed) { return; }
        search = { status: "ready", papers: hits.map((hit) => ({
          libraryID: hit.libraryID, itemKey: hit.itemKey, title: hit.title, authors: hit.authors, ...(hit.year ? { year: hit.year } : {}),
        })) };
        render();
      }).catch((error) => {
        ztoolkit.log("[reader-link] library search", error);
        if (generation === searchGeneration && !closed) { search = { status: "ready", papers: [] }; render(); }
      });
    }, SEARCH_DELAY);
  };

  dialogData.loadCallback = () => {
    const doc = dialog.window.document;
    const input = doc.getElementById("unizero-link-search") as HTMLInputElement | null;
    input?.addEventListener("input", () => { query = input.value; runSearch(); });
    input?.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        selected = moveSelection(rows, selected, event.key === "ArrowDown" ? 1 : -1);
        render();
      } else if (event.key === "Enter") {
        event.preventDefault();
        choose();
      } else if (event.key === "Escape") {
        event.preventDefault();
        chosen = undefined;
        dialog.window.close();
      }
    });
    render();
    input?.focus();
    void citedPapers(source).then((state) => { references = state; }).catch((error) => {
      ztoolkit.log("[reader-link] cached References", error);
      references = { status: "ready", loaded: false, papers: [] };
    }).then(render);
  };
  dialogData.unloadCallback = () => {
    closed = true;
    searchGeneration += 1;
  };

  dialog.open("Link to paper", { width: 560, height: 500, centerscreen: true, resizable: true });
  return (dialogData.unloadLock.promise as Promise<void>).then(() => chosen);
}
