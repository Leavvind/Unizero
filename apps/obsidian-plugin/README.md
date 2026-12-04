# UniZero for Obsidian

Search Zotero papers, cite them with durable Markdown links, and open their metadata,
Raw Markdown, Canvas, or PDF. Zotero stays canonical for bibliographic data; the plugin
talks to the local UniZero bridge and triggers Zotero-side work only on explicit user
actions.

## Requirements

Desktop Obsidian and a running Zotero 7+ with the UniZero add-on (`BRIDGE_API_VERSION` 2)
and Zotero's HTTP server enabled (`extensions.zotero.httpServer.enabled`).

## Development

```bash
(cd ../../packages/links && npm ci)  # shared link parser (local file dependency)
npm install
npm run check
npm test
npm run build
```

`npm run dev` watches for changes. Copy or symlink `manifest.json`, `main.js`, and
`styles.css` into `<vault>/.obsidian/plugins/unizero/`, then reload the plugin.

- Code layout: [PROJECT_STRUCTURE.md](../../docs/PROJECT_STRUCTURE.md#obsidian-default-product-surface)

## Core features

### Panes and search

- **Library pane**: browse libraries/collections (subcollections on by default), insert
  citations, or open PDF / Raw / Canvas.
- **Item pane**: paper metadata and four tabs:
  - **Key**: passages in this paper's own Raw/Canvas linking to itself (excluded from
    References/Citations).
  - **References / Citations**: outgoing and incoming links grouped into **Papers**
    (between papers' Raw/Canvas) and **Notes** (Vault notes and other Markdown
    attachments), with paragraph context and inline PDF jumps. Reading Zotero Raw/Canvas
    requires **Index Zotero documents**.
  - **Bibliography**: cached provider References, Citations, and Relation (fetches only
    on explicit **Fetch from providers**).
- **Search modal** (**Search the Zotero library**): `↵` Item pane, `Mod+↵` PDF,
  `Shift+↵` Raw, `Alt+↵` Canvas.

### `@` citations and links

- Type `@query` (`@zotero` / `@vault` to narrow) to insert `[Author, year](unizero://paper/libraryID/itemKey)`.
  - `[label](@query)` keeps your label; **Link selection to a paper or document…** wraps
    selected text.
  - `↵` finishes; `Tab` / `Shift+↵` chains into `.md` / `.pdf`; `#` or `^` chains into
    headings or block IDs.
  - `-@` writes a render-only link (`title="nocite"`): clickable, styled as a grey dashed
    tag, excluded from all indexes and panes.
  - **Search online…** / **Look up DOI / arXiv…** queries Zotero's providers on demand
    and prompts before adding a new paper to Zotero.
- **Link targets** (`unizero://` inside Obsidian; external callers use
  `obsidian://unizero?target=<encoded-uri>`):

| Destination | Opens |
| --- | --- |
| `unizero://paper/1/HLP48L8X` | Item pane |
| `unizero://paper/1/HLP48L8X.pdf?page=15` | Physical PDF page 15 |
| `unizero://paper/1/HLP48L8X.md#Methods` | Raw at exact heading |
| `unizero://paper/1/HLP48L8X.md#%5Eresult-01` | Raw at block ID `^result-01` |
| `unizero://paper/1/HLP48L8X.md?attachment=ABCD1234#Methods` | Specific Markdown attachment (404 if missing) |
| `unizero://note/<vaultID>/<UID>#Methods` | Vault note by UID at heading |

Missing/ambiguous anchors still open the resolved file with a notice and never rewrite
links. Use **Choose location for the UniZero link at the cursor** to edit a link target
in place. Design: [UNICONNECTION.md](../../docs/UNICONNECTION.md).

### Vault UIDs, Backlinks, and indexing

- **UIDs**: reads frontmatter `uid` by default (optional filename regex). Written only
  on explicit user actions (**Set current document UID**, linking to a UID-less note, or
  Unlinked mentions **Link**). Duplicate UIDs halt navigation. Use **Treat as a new
  Vault…** when cloning a vault.
- **UniZero Backlinks / Outgoing links**: follow the active Vault note (or active Zotero
  attachment's parent paper), combining UniZero links with Obsidian's native links and
  on-demand **Unlinked mentions**.
- **Indexing & Zotero sync**: incrementally indexes Vault Markdown/Canvas
  (`link-index-v1.json`, rebuildable). Optional **Index Zotero documents** polls
  `/link-sources` locally. **Show Vault notes in Zotero** (on by default) pushes changed
  Vault paper mentions to Zotero's Uniconnection tab.

### Raw, Canvas, and capture

- **Raw & Canvas**: **Convert** creates `unizero:raw` and `unizero:raw-backup`
  (re-converting updates only Raw Backup). **Canvas** (`unizero:canvas`) is created empty
  in Zotero storage on first open. Manage conversion, restore, and trash through plugin
  menus—never rename or delete files directly in Zotero's `storage/`.
- **Clipboard capture** (`Capture:` status bar): converts annotations copied in Zotero
  while Obsidian is in the background into Markdown quotes with PDF links—either **Auto
  capture** at cursor or **Add to the map** as a new Canvas Card (default: **Off**).
- **Highlights linked in Zotero**: polls highlights queued via Zotero reader's
  **Link to…** and appends them into the source paper's Canvas (**Linked papers** Group)
  without stealing focus; it checks at once when Obsidian regains focus, and
  **Take highlights linked in Zotero now** also retries papers whose Canvas could not be written
  ([UNICONNECTION.md §8](../../docs/UNICONNECTION.md#8-高亮暂存到-canvas)).
- **Merge Cards**: joins selected Canvas text Cards in reading order into the topmost
  Card, preserving connections (undoable; uses undocumented Canvas internals).
