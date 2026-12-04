# Architecture

## System

```mermaid
flowchart LR
    Obsidian["Obsidian plugin / MCP server"]
    Bridge["Zotero HTTP bridge\nGET + artifact actions"]

    subgraph Addon["Zotero add-on · TypeScript"]
        Server["src/server"]
        Features["Views and feature orchestration"]
        Adapters["Zotero adapters"]
        Providers["Scholarly providers"]
        Cache["Per-item reference cache"]
        Index["UniConnection index"]
        Catalog["Paper catalog"]
        Client["Runtime client"]
    end

    Zotero["Zotero library"]

    subgraph Runtime["Paper runtime · Python"]
        API["HTTP /api/v1"]
        App["Jobs and use cases"]
        Pipeline["Document pipeline"]
        IO["MinerU and filesystem"]
    end

    Obsidian --> Bridge
    Bridge --> Server
    Server --> Features
    Server --> Cache
    Server --> Index
    Features --> Adapters
    Features --> Providers
    Features --> Catalog
    Features --> Client
    Providers --> Cache
    Cache --> Index
    Adapters --> Zotero
    Client --> API
    API --> App
    App --> Pipeline
    Pipeline --> IO
```

**Main path:** Obsidian plugin / MCP server → localhost bridge on Zotero’s HTTP server →
add-on data plane (cache, derived relations, conversion) → Zotero items / scholarly
providers / paper runtime.

Metadata and literature relations run in the add-on. PDF/EPUB conversion, artifact
publishing, and Markdown annotation injection require the local runtime.

**Shared link parser.** `packages/links` (`@unizero/links`) holds the `unizero://` grammar,
Markdown / Canvas link scanning, evidence units and link roles. The Obsidian plugin and
the add-on both link it as a local file dependency and bundle it, so they agree on what
counts as one mention; it carries no host APIs and no Node built-ins. The MCP server does
not scan notes and does not use it yet.

## Add-on layers

| Layer | Current paths | Role |
| --- | --- | --- |
| Lifecycle | `src/hooks.ts`, `src/core/` | Register and clean up features per window |
| Features | `src/features/` | Conversion and annotation command orchestration |
| Bridge | `src/server/` | Endpoints for Obsidian and the MCP server; see [Bridge contract](#bridge-contract) |
| UI | `src/ui/` | Menus, panel, Uniconnection (`unizeroHome.ts`) |
| Dialog content | `addon/chrome/content/` | Privileged XHTML/JS: `panel`, `preferences` |
| Zotero adapters | `src/zotero/` | Read and mutate Zotero items, attachments, and excerpt notes |
| Providers | `src/modules/*Api.ts`, `src/modules/resolve.ts` | Scholarly HTTP access and normalization |
| Cache | `src/modules/localStorage.ts`, `src/modules/literatureCache.ts` | Per-item shards under the add-on data directory |
| Derived index | `src/modules/uniConnection.ts`, `src/modules/uniConnectionSync.ts` | Reverse-reference index, excerpts, and coupling |
| Paper links | `src/modules/paperLinkIndex.ts`, `src/zotero/paperLinkSources.ts` | Paper-to-paper mentions read from Raw / Canvas files with `packages/links` |
| Catalog | `src/projects/` | Paper catalog and project canvas schemas and local object persistence |
| Runtime boundary | `src/runtime-client/` | Contract types, HTTP, launch, process state |

`src/modules/` holds the established relations data plane (`views.ts`), metadata, provider, and cache code. New
code uses the specific directories above; split existing modules only when a change needs
that seam.

Feature IDs statically registered in `src/core/features.ts`: `literature.relations`
(derived index, Uniconnection tab and item menu, preferences),
`library.metadata`, `document.convert`, `annotations`, and `obsidian.bridge`.

## Bridge contract

Neither the Obsidian plugin nor the MCP server holds a second bibliographic store. Both
call `/unizero/v1/*` on Zotero’s loopback HTTP server (`BRIDGE_API_VERSION = 2` in
`apps/zotero-addon/src/server/bridgePayloads.ts`). This boundary is unrelated to the
add-on ↔ runtime `/api/v1` contract.

Invariants:

- **Mostly read-only and non-destructive.** GET endpoints never mutate Zotero or the
  catalog. POST endpoints act only on a paper's own conversion or Raw/Canvas attachments
  and never erase files or write arbitrary content. Three exceptions: `POST
  /vault-mentions` replaces the plugin's derived snapshot of Vault links in the add-on's
  own cache and touches no Zotero item; `POST /items` adds one paper by identifier, with
  metadata the add-on resolves itself, and never edits or removes an existing item;
  `POST /canvas-staging/ack` only removes requests the plugin has written from the
  add-on's own staging queue. Bibliographic edits require a separate contract.
- **Capability-announced evolution.** Compatible endpoints, parameters, and fields are
  advertised in `GET /ping` `capabilities` (`templates`, `canvas`, `trash`, `restore-raw`,
  `subcollections`, `artifacts`, `markdown-attachments`, `link-sources`, `link-targets`,
  `excerpts`, `vault-mentions`, `discover`, `import`, `canvas-staging`) while keeping `BRIDGE_API_VERSION`
  at 2.
- **Add-on owns attachment rules.** Consumers discover PDFs, `unizero:<kind>` artifacts,
  and linkable Markdown/Canvas files through the bridge rather than inspecting Zotero tags
  or storage directories. Raw and ordinary Markdown/Canvas attachments qualify as linkable
  documents; Raw Backup, generated exports, and foreign files do not.
- **No unbidden network or process startup.** `GET /relations` answers from cache
  (`loaded: false` on a miss) unless explicit `fetch=1` is passed; `GET /discover` and
  `POST /items` reach providers only because calling them is the request; `GET /templates`
  reports `available: false` rather than starting a stopped runtime. Rendering a note
  never triggers provider calls or conversion.
- **Durable identity.** Persisted links use `libraryID` + `itemKey`. Citekeys are aliases;
  ambiguity is reported, never resolved silently.

| Endpoint | Key behavior |
| --- | --- |
| `GET /ping` | `api` version, `capabilities`, and `ready` state |
| `GET /paper`, `GET /suggest` | Item metadata and attachment links by `libraryID`+`itemKey` or citekey; free-text search |
| `GET /collections`, `GET /collection-items` | Libraries, collections, and papers (`subcollections=1` includes descendant collections) |
| `GET /artifacts` | Paper PDFs, `unizero:<kind>` artifacts (with source PDF), and linkable `markdowns` |
| `GET /link-sources` | Paged snapshot (`scan`, `offset`, `limit`) of linkable Zotero documents; expired scan returns 409, incomplete scan never prunes |
| `GET /link-target` | Parent-scoped attachment resolution; missing explicit `attachment` returns 404 without fallback |
| `GET /relations` | Cached `references`, `citations`, or `relation` (`fetch=1` queries providers); includes user `excerpts` even when `loaded: false` |
| `GET /templates` | Templates of an already-running runtime (`available: false` when stopped) |
| `POST /convert` | Starts conversion with `conversion.defaultTemplate` or optional `template`; trashes and replaces a Raw whose file is missing |
| `POST /canvas` | Returns `unizero:canvas`, creating an empty `.canvas` first if absent; accepts no file body |
| `POST /trash`, `POST /restore-raw` | Moves `kind=raw\|canvas` to Zotero trash; copies Raw Backup into a new Raw and trashes the old one |
| `GET /discover` | Online search (`q`, `limit` ≤ 20): an exact DOI / arXiv / S2 ID lookup, else Semantic Scholar search with OpenAlex fallback; with `libraryID`, each result's `inLibrary` + `itemKey`; 502 when every provider fails |
| `POST /items` | JSON body `libraryID`, optional `collectionKey` or `besideItemKey` (file with that item's collections) and `attachments`, and `doi` / `arxiv` / `semanticScholarPaperId` only (other fields 400); returns the existing item (200) or creates one (201) via Zotero's identifier translators, else provider metadata; a title-only duplicate match must agree on year and not contradict any identifier; imports into one library run one at a time; read-only library 403; 502 creates nothing |
| `POST /vault-mentions` | JSON body: one Vault's full snapshot of paper links in its notes (`vaultID`, `vaultName`, `mentions`); replaces that Vault's previous snapshot; a malformed body is rejected whole (400) |
| `GET /canvas-staging` | Highlights staged in the reader for papers' Canvases ([UNICONNECTION.md §8](UNICONNECTION.md#8-高亮暂存到-canvas)), oldest first (`limit` ≤ 200, default 50), with the `pending` total; reading changes nothing |
| `POST /canvas-staging/ack` | JSON body `ids` (≤ 500): forgets those requests once the plugin has written them; unknown ids are ignored, a malformed body is 400; touches no Zotero item |

The Obsidian application layer maintains its own rebuildable document-link index fed by
Vault events and opt-in Zotero `/link-sources` scans. Vault targets use logical `vaultID`
+ UID (paths are derived); editing a local attachment happens directly in Obsidian and
never writes back to the relation cache or Paper catalog. Zotero cannot read the Vault,
so the plugin (`src/vaultMentionSync.ts`, setting **Show Vault notes in Zotero**) posts
the paper links in Vault notes to `POST /vault-mentions` after its index settles, and
only when they changed.

## Paper catalog

Stored under `<dataDir>/unizero/literature/` (`src/projects/paperCatalog.ts`). Every
Zotero-initiated References or Citations snapshot load materializes results as stable
Paper documents (retention climbing `cache → pinned → zotero`, converged by DOI / arXiv /
S2 / OpenAlex aliases or query-scoped fingerprints) along with
`LiteratureCitationObservation` records; unreferenced `cache` Papers are garbage-collected
after snapshot replacement. Since the legacy Home Board was removed, nothing in the add-on
reads the catalog back.

## Derived relations index

`UniConnection` (`src/modules/uniConnection.ts`) is memory-only and rebuildable from
per-item `References-Resolved-v4` cache shards, item identifiers, and child notes tagged
`unizero:excerpts`. It serves bibliographic coupling (`coupledWith`, the Relation list in
the Paper pane's Bibliography), the bridge's `GET /relations` (`relationsOf`, plus the
`excerpts` field), and the project canvas's dashed lines and Related list
(`libraryReferences`, `relationsOf`). Uniconnection's References / Citations come
from Raw / Canvas links instead (`src/modules/paperLinkIndex.ts`, see
[Host surface](#host-surface-uniconnection)):

- **Stable edge keys only.** `edgeIdentity` yields `doi:` / `arxiv:` / `s2:`; rows without
  one are skipped rather than keyed by title.
- **No Zotero display fields.** Stores scoped item keys and edge keys (plus excerpt text
  snapshots); `views.ts` / UI models enrich display metadata at query time.
- **All edges indexed; library filtering happens at query time.**
- **Direct shard reads on bulk build**, bypassing the 32-entry resident cache LRU.
- **Incremental maintenance.** `uniConnectionSync` observes item and excerpt-note changes;
  a References refresh awaits shard write + `ingestItem` before resolving.
- **Same-library item-to-item excerpts.** Excerpt sections pointing into the same library
  count in `relationsOf` even without a provider edge; cross-library links are ignored.

Design constraints: [UNICONNECTION.md §5](UNICONNECTION.md#5-书目反向索引与文献耦合).

## Runtime boundary

The add-on calls `/api/v1` (`packages/contracts/http/v1.schema.json`, mirrored in
TypeScript and Pydantic); neither process reaches into the other's internals. Runtime
layers (`api/`, `application/`, `pipeline/`, `providers/`, `composition.py`) keep all
mutable state under a single runtime home resolved by `paths.py`. On each side the
boundary code stays thin: the add-on's `src/runtime-client/` holds transport concerns
only, never document-processing logic, and the runtime's `api/` handlers validate and map
requests while `application/` services orchestrate.

During conversion, `transform.content` extracts ordered bibliography records from MinerU's
full content list before stripping the Markdown bibliography; the add-on stores those
records in the `ZoMiner References` (`unizero:references`) JSON attachment and owns all
provider matching and library resolution.

## Data ownership

| Data | Owner |
| --- | --- |
| Bibliographic fields, item relations, PDF annotations | Zotero items and attachments |
| Citation excerpts (passages of A attached to cited paper B) | A's child note tagged `unizero:excerpts` (written only by `src/zotero/excerptNotes.ts`) |
| Provider responses | Per-item cache shards under the add-on data directory |
| Reverse-reference index and coupling | Derived in memory from reference shards and excerpt notes |
| Paper links in Vault notes, for Uniconnection | Obsidian plugin's Vault index; Zotero keeps the last snapshot per Vault in `<dataDir>/unizero/vault-mentions.json` (derived cache) |
| Highlights linked to a paper in the reader, until Obsidian writes them into the Canvas | `<dataDir>/unizero/canvas-staging.json` (the user's choices, removed only by the plugin's `POST /canvas-staging/ack`) |
| Stable external/library paper records | Paper catalog (`<dataDir>/unizero/literature/`, currently write-only) |
| Conversion templates, jobs, and work files | Paper runtime and runtime home |
| Published vault Markdown and `uid` frontmatter | User-selected filesystem destination (runtime supplies default `uid`) |
| Converted paper text in Zotero | Imported Markdown `unizero:raw` (user-edited, never overwritten) + `unizero:raw-backup` (replaced per conversion) |
| Extracted PDF bibliography | `ZoMiner References` JSON attachment (`unizero:references`) |
| Zotero item ↔ Obsidian URL binding | Per-library JSON outside the item shard tree (preserves user-edited `obsidian://` URLs across reconversion) |
| Generated attachment identity | `unizero:<kind>` tags (never display titles) |

Exact add-on paths: [Stored state](../apps/zotero-addon/README.md#stored-state).

## Host surface: Uniconnection

- **Uniconnection** (`src/ui/unizeroHome.ts`, `Zotero_Tabs.add` type `unizeroHome` — the
  internal type keeps its name, and has no `-` because Zotero splits tab types on
  hyphens): a main-window tab of paper-to-paper relations. On open, reselect and reload —
  including 1.5 s after any item, tag or collection change while the tab is visible — it
  refreshes the memory-only paper-link index (`src/zotero/paperLinkSources.ts`): every Raw /
  Canvas attachment is listed through `listLinkSources`, checked by attachment version,
  size and modification time, and only changed files are read and parsed with
  `packages/links`. Its one surface is the project canvas (`src/ui/projectCanvas.ts`),
  whose drawer shows the paper page. Provider References are fetched through `views.ts`
  only on a Fetch References click; `ensureCanvasAttachment` on `+ Canvas` is the tab's
  only change to Zotero items, and project canvases are the user's own files
  (`src/projects/projectCanvasStore.ts`). Citations also lists
  the Vault notes from the plugin's snapshots (`src/zotero/vaultMentionStore.ts`, which
  reloads open tabs when one arrives) by name only; clicking one opens the note at its
  first mention through `obsidian://unizero?vault=…&vaultID=…&file=…&line=…&node=…`. A
  mention's Canvas or Raw button opens the paper's Zotero Canvas at the card, or its Raw
  at the line, through `obsidian://unizero?libraryID=…&itemKey=…&canvas=…&node=…` or
  `…&raw=…&line=…`, which carry only Zotero identity; the plugin finds the file through
  `/artifacts`. Because Zotero aborts
  startup tab restoration on an unregistered tab type, each window's
  `Zotero_Tabs.getState` is wrapped to omit the tab from saved sessions, and all wrappers,
  hooks, toolbar buttons, menu entries and tabs are cleaned up on window unload and
  shutdown; the index is cleared on shutdown.

The **UniZero item-pane section** (`src/ui/paperSection.ts`, `Zotero.ItemPaneManager`
section registered once and unregistered on shutdown, its stylesheet per main window)
shows the selected paper's Raw / Canvas buttons and its forward and backward links from the
same paper-link index and Vault snapshots; rendering refreshes the index (reusing a pass
under 30 s old; returning focus to a main window, ↻, and a finished Convert always
recheck the files) and never reaches a provider or the runtime. Its only writes are on click:
**Convert** (`convertItems` with the default template) and **+ Canvas**
(`ensureCanvasAttachment`). It replaces the retired provider References / Citations
section; the UniConnection full window stays retired
([UNICONNECTION.md §4.1](UNICONNECTION.md#41-zotero-uniconnection-标签页)).

The reader's annotation context menu gains **Link** entries
(`src/ui/readerLinkMenu.ts`, `Zotero.Reader.registerEventListener("createAnnotationContextMenu")`
plus `"renderToolbar"` to read ahead, both registered once under the add-on's ID and
removed on shutdown). It offers the paper itself, the library papers the highlight's
author–year citations name (`src/modules/inTextCitations.ts`,
`src/zotero/citationCandidates.ts`), and a picker; it reads only the paper's cached
References and the library. Choosing a paper queues the
highlights in `canvas-staging.json` (creating the paper's empty Canvas through
`ensureCanvasAttachment` when it has none) for the plugin to write
([UNICONNECTION.md §8](UNICONNECTION.md#8-高亮暂存到-canvas)).

UI behavior and constraints: [UNICONNECTION.md §4](UNICONNECTION.md#4-界面与宿主边界). Unfinished
work lives in [ROADMAP.md](ROADMAP.md).
