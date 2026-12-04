/**
 * `Uniconnection: Link to paper…` in the reader's annotation context menu
 * (docs/UNICONNECTION.md §8): pick a paper A for the selected highlights of paper X,
 * and they are staged for Card A of X's Canvas, which the Obsidian plugin writes.
 *
 * The reader's menu API takes flat entries only (no submenus), so the entry names
 * its section. The listener is process-wide: it is registered once, under the
 * add-on's plugin ID so Zotero also drops it if the add-on goes away uncleanly, and
 * removed on shutdown. The picker reads only local state — the paper, the library
 * papers in its cached References, and a search of its library — never a provider.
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
import { libraryHit, searchLibrary } from "../zotero/librarySearch";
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

const SEARCH_LIMIT = 20;
const SEARCH_DELAY = 200;

let listener: ((event: MenuEvent) => void) | undefined;

export function registerReaderLinkMenu(): void {
  if (listener) { return; }
  const reader = Zotero.Reader as unknown as Partial<_ZoteroTypes.Reader>;
  if (typeof reader.registerEventListener !== "function") { return; }
  listener = (event) => addMenuEntry(event);
  reader.registerEventListener("createAnnotationContextMenu", listener, config.addonID);
}

export function unregisterReaderLinkMenu(): void {
  if (!listener) { return; }
  const reader = Zotero.Reader as unknown as Partial<_ZoteroTypes.Reader>;
  try {
    reader.unregisterEventListener?.("createAnnotationContextMenu", listener);
  } catch (error) {
    ztoolkit.log("[reader-link] could not remove the annotation menu entry", error);
  }
  listener = undefined;
}

function readerAttachment(reader: MenuEvent["reader"]): Zotero.Item | undefined {
  const known = (reader as { _item?: Zotero.Item })._item;
  if (known) { return known; }
  const item = Zotero.Items.get(reader.itemID as number) as Zotero.Item | false;
  return item || undefined;
}

function addMenuEntry({ reader, params, append }: MenuEvent): void {
  try {
    const attachment = readerAttachment(reader);
    const source = paperOfAttachment(attachment);
    if (!attachment || !source) { return; }
    const keys = [...(params.ids || [])];
    const count = quotableAnnotations(attachment, keys).length;
    if (!count) { return; }
    append({
      label: count > 1 ? `Uniconnection: Link ${count} highlights to paper…` : "Uniconnection: Link to paper…",
      onCommand: () => { void linkToPaper(attachment, source, keys); },
    });
  } catch (error) {
    // A failure here must not take the reader's own menu down with it.
    ztoolkit.log("[reader-link] annotation menu", error);
  }
}

async function linkToPaper(attachment: Zotero.Item, source: Zotero.Item, keys: string[]): Promise<void> {
  try {
    const picked = await pickPaper(source);
    if (!picked) { return; }
    const target = Zotero.Items.getByLibraryAndKey(picked.libraryID, picked.itemKey) as Zotero.Item | false;
    if (!target || target.deleted || !target.isRegularItem()) {
      showError("That paper is no longer in the library.");
      return;
    }
    // Read again: the highlights may have changed while the picker was open.
    const annotations = quotableAnnotations(attachment, keys);
    const { canvasCreated, staged } = await stageHighlights(source, target, annotations);
    const card = target.id === source.id ? "its Key Card" : `the Card of ${paperCredit(picked)}`;
    showSuccess(`${staged === 1 ? "Highlight" : `${staged} highlights`} staged for ${card} in this paper's Canvas`
      + `${canvasCreated ? " (Canvas created)" : ""}; Obsidian adds ${staged === 1 ? "it" : "them"} while the UniZero plugin runs.`);
  } catch (error) {
    if (error instanceof StagingRefused || error instanceof StagingError) {
      showError(error.message);
      return;
    }
    ztoolkit.log("[reader-link] staging failed", error);
    Zotero.logError(error as Error);
    showError(`Could not stage the highlight: ${(error as Error)?.message || error}`);
  }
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

  dialog.open("Uniconnection: Link to paper", { width: 560, height: 500, centerscreen: true, resizable: true });
  return (dialogData.unloadLock.promise as Promise<void>).then(() => chosen);
}
