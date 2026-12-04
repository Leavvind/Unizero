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
  without erasing files, with three scoped exceptions: `POST /vault-mentions` replaces a
  Vault's derived mention snapshot; `POST /items` adds a new item by identifier (metadata
  resolved by the add-on, never edits/deletes); `POST /canvas-staging/ack` removes written
  requests from the staging queue.
- **Capability-announced evolution.** Compatible additions are advertised in `GET /ping`
  `capabilities` (`templates`, `canvas`, `trash`, `restore-raw`, `subcollections`,
  `artifacts`, `markdown-attachments`, `link-sources`, `link-targets`, `excerpts`,
  `vault-mentions`, `discover`, `import`, `canvas-staging`, `canvas-staging-skip`) without bumping
  `BRIDGE_API_VERSION`.
- **Add-on owns attachment rules.** Consumers discover PDFs, `unizero:<kind>` artifacts,
  and linkable Markdown/Canvas files through the bridge—never by walking Zotero storage.
  Raw and ordinary Markdown/Canvas attachments are linkable; Raw Backup and generated
  exports are not.
- **No unbidden network or process startup.** `GET /relations` serves cache (`loaded: false`
  on miss) unless `fetch=1` is passed; `GET /discover` and `POST /items` hit providers only
  when called; `GET /templates` reports `available: false` if the runtime is stopped.
- **Durable identity.** Persisted links use `libraryID` + `itemKey`. Citekeys are aliases;
  ambiguity is reported, never resolved silently.

| Endpoint | Key behavior |
| --- | --- |
| `GET /ping` | `api` version, `capabilities`, and `ready` state |
| `GET /paper`, `GET /suggest` | Item metadata/attachments by `libraryID`+`itemKey` or citekey; free-text search |
| `GET /collections`, `GET /collection-items` | Libraries, collections, and papers (`subcollections=1` includes descendants) |
| `GET /artifacts` | Paper PDFs, `unizero:<kind>` artifacts (with source PDF), and linkable `markdowns` |
| `GET /link-sources` | Paged snapshot (`scan`, `offset`, `limit`) of linkable Zotero documents; expired scan → 409 |
| `GET /link-target` | Parent-scoped attachment resolution; missing explicit `attachment` → 404 (no fallback) |
| `GET /relations` | Cached `references`, `citations`, or `relation` (`fetch=1` queries providers); always includes `excerpts` |
| `GET /templates` | Templates from a running runtime (`available: false` when stopped) |
| `POST /convert` | Starts conversion with default or named template; replaces missing-file Raw via trash |
| `POST /canvas` | Returns `unizero:canvas`, creating an empty `.canvas` if absent (no file body) |
| `POST /trash`, `POST /restore-raw` | Moves `raw\|canvas` to Zotero trash; restores Raw from Raw Backup |
| `GET /discover` | Online search (`q`, `limit` ≤ 20) by identifier or Semantic Scholar / OpenAlex; 502 if all fail |
| `POST /items` | Adds item by identifier (`doi`/`arxiv`/`semanticScholarPaperId`) or returns existing duplicate (200/201; read-only library → 403; serialized per library) |
| `POST /vault-mentions` | Replaces one Vault's derived paper-link snapshot (`vaultID`, `vaultName`, `mentions`); malformed → 400 |
| `GET /canvas-staging` | Reads oldest-first staged reader highlights (`limit` ≤ 200; `skip` = `libraryID/itemKey,…` leaves out source papers the plugin cannot write yet) and the total `pending` count; read-only ([UNICONNECTION.md §8](UNICONNECTION.md#8-高亮暂存到-canvas)) |
| `POST /canvas-staging/ack` | Removes written request `ids` (≤ 500) from the staging queue; touches no Zotero item |

The Obsidian plugin keeps its own rebuildable document-link index (Vault events + opt-in
`/link-sources` scans) using logical `vaultID` + UID, and pushes changed Vault paper links
to `POST /vault-mentions` (`src/vaultMentionSync.ts`) so Zotero can display them.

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
| Highlights linked to a paper in the reader, until Obsidian writes them into the Canvas | `<dataDir>/unizero/canvas-staging.json` (the user's choices, removed only by the plugin's `POST /canvas-staging/ack`; an unreadable file is set aside as `canvas-staging.json.unreadable-<time>`, never overwritten) |
| Stable external/library paper records | Paper catalog (`<dataDir>/unizero/literature/`, currently write-only) |
| Conversion templates, jobs, and work files | Paper runtime and runtime home |
| Published vault Markdown and `uid` frontmatter | User-selected filesystem destination (runtime supplies default `uid`) |
| Converted paper text in Zotero | Imported Markdown `unizero:raw` (user-edited, never overwritten) + `unizero:raw-backup` (replaced per conversion) |
| Extracted PDF bibliography | `ZoMiner References` JSON attachment (`unizero:references`) |
| Zotero item ↔ Obsidian URL binding | Per-library JSON outside the item shard tree (preserves user-edited `obsidian://` URLs across reconversion) |
| Generated attachment identity | `unizero:<kind>` tags (never display titles) |

Exact add-on paths: [Stored state](../apps/zotero-addon/README.md#stored-state).

## Host surface: Uniconnection

- **Uniconnection tab** (`src/ui/unizeroHome.ts`, tab type `unizeroHome`—no hyphens because
  Zotero splits tab types on `-`): hosts the project canvas (`src/ui/projectCanvas.ts`) and
  its paper drawer. Refreshes the memory-only paper-link index incrementally from
  `listLinkSources` (`packages/links`) plus pushed Vault snapshots (`vaultMentionStore.ts`).
  Opens Raw/Canvas/Vault notes in Obsidian via `obsidian://unizero` using Zotero or Vault
  identity only. Wraps each window's `Zotero_Tabs.getState` to omit the tab from saved
  sessions (preventing Zotero startup-restore failure on unregistered tab types) and cleans
  up all hooks, wrappers, and indexes on unload/shutdown.
- **UniZero item-pane section** (`src/ui/paperSection.ts`, `Zotero.ItemPaneManager`):
  shows Raw/Canvas actions and links from the same paper-link index and Vault snapshots.
  Read-only on render; only explicit **Convert** and **+ Canvas** clicks write to Zotero.
  Replaces the retired provider References/Citations section
  ([UNICONNECTION.md §4.1](UNICONNECTION.md#41-zotero-uniconnection-标签页)).
- **Reader highlight linking** (`src/ui/readerLinkMenu.ts`): registers one **Link to…**
  entry on `createAnnotationContextMenu` (unregistered on shutdown). Performs no lookup on
  right-click; on selection, matches in-text citations against a lazy per-paper memory
  table (`src/zotero/citationCandidates.ts`) and queues chosen highlights into
  `canvas-staging.json` (creating an empty Canvas if needed) for Obsidian to write
  ([UNICONNECTION.md §8](UNICONNECTION.md#8-高亮暂存到-canvas)).

UI behavior and design constraints: [UNICONNECTION.md §4](UNICONNECTION.md#4-界面与宿主边界).
