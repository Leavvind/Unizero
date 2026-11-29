# UniZero Zotero Add-on

The Zotero backend for UniZero: owns Zotero lifecycle, preferences, scholarly-provider
access, item and attachment mutations, the derived relation index, the localhost bridge
used by Obsidian and the MCP server, and the client for the local paper runtime.

## Capabilities

**Bridge (`src/server/`)**

- Loopback endpoints under `/unizero/v1/*` on Zotero’s HTTP server.
- Read-only discovery for libraries, collections, papers, PDFs, `unizero:<kind>` and
  linkable Markdown/Canvas attachments, cached relations + excerpts, citekeys, and running
  runtime templates; non-destructive POSTs for conversion and a paper's own Raw / Canvas
  attachments.
- Explicit online search (`GET /discover`) and adding one paper by DOI / arXiv / S2 ID
  (`POST /items`), which returns the existing item instead of creating a duplicate.
- Contract and endpoint table: [Bridge contract](../../docs/ARCHITECTURE.md#bridge-contract).

**Literature data & UniConnection**

- Metadata candidate lookup and identifier updates.
- **Uniconnection** (`src/ui/unizeroHome.ts`, items toolbar button or the item menu's
  **Show in Uniconnection**): a main-window tab of paper-to-paper relations taken from the
  `unizero://paper/…` links written in papers' Raw and Canvas (read when the tab opens or
  reloads; `src/zotero/paperLinkSources.ts`; render-only `"nocite"` links are skipped). The overview pairs papers worked on (left)
  with papers they mention (right); each mention shows its paragraph, a PDF button for any
  `zotero://open-pdf` link in it, and the Raw or Canvas holding it. Citations also list
  the Obsidian Vault notes that mention a paper, as the plugin last reported them
  (`POST /vault-mentions`; the status line shows when), by name only: clicking one opens
  the note in Obsidian at its first mention. Double-click a paper
  for its page: References, Citations, and a folded **Bibliography** of provider
  References / Citations and the library Relation list (cache only until **Fetch**).
  A mention's **Canvas** button opens the Canvas in Obsidian with that card selected;
  **Raw** opens the Raw in Obsidian at the mention's line.
- **UniZero item-pane section** (`src/ui/paperSection.ts`, in the library and reader
  sidebars): the selected paper's **Raw** (opens in Obsidian; **Convert** with the default
  template when the paper has a PDF and no Raw yet) and **Canvas** (opens in Obsidian;
  **+ Canvas** creates an empty one first) — Shift-click opens either with Zotero instead —
  plus **Forward links** (papers its Raw / Canvas link to) and **Backward links** (papers
  whose Raw / Canvas link to it, and Vault notes). A paper row unfolds to its passages
  with PDF and Raw / Canvas buttons; double-click opens its Uniconnection page.
- Durable Paper catalog (`src/projects/`): [Paper catalog](../../docs/ARCHITECTURE.md#paper-catalog).

**Conversion and annotations**

- PDF and EPUB conversion commands (`conversion.defaultTemplate`, default `Journal Papers`;
  use `Books EPUB` for EPUBs) and `ZoMiner References` (`unizero:references`) extraction.
- **Raw** (`unizero:raw`, user-edited working copy, created once and never overwritten)
  and **Raw Backup** (`unizero:raw-backup`, replaced on each conversion), with sibling
  `attachments/` images — one pair per PDF when a paper has supplements.
- Annotation export, vault Markdown injection, and runtime job/template management.

Document conversion and annotation injection require `services/paper-runtime`; everything
else runs inside Zotero alone.

Where files live and how external dialogs (`addon/chrome/content/`) are wired:
[PROJECT_STRUCTURE.md](../../docs/PROJECT_STRUCTURE.md#zotero-data-plane-bridge-and-runtime)
and [Zotero constraints](../../AGENTS.md#zotero-constraints).

## Stored state

| State | Location |
| --- | --- |
| Per-item provider caches | `<Zotero data dir>/unizero/cache/` shard tree |
| Paper catalog and citation observations | `<Zotero data dir>/unizero/literature/` |
| Zotero item ↔ Obsidian URL bindings | `<Zotero data dir>/unizero/markdown-links/<libraryID>.json` |
| Extracted PDF bibliography | Owned `ZoMiner References` JSON attachment (`unizero:references`) |
| Citation excerpts | Child note of the citing paper tagged `unizero:excerpts` |
| Vault notes' paper links (from the Obsidian plugin) | `<Zotero data dir>/unizero/vault-mentions.json` (derived; deleting it waits for the next push) |
| Preferences | Zotero preference branch, defaults in `addon/prefs.js` |

The derived relation index is memory-only. Empty Citations responses are cached for 24h
only when at least one provider answered normally. Resident in-memory caches are small and
bounded; evicted entries reload from disk when disk caching is enabled.

## Runtime connection

Talks to `/api/v1` on `127.0.0.1`. Launch resolution (`src/runtime-client/launch.ts`)
checks: configured server script → configured Python → `PATH` Python importing
`unizero_runtime` → `unizero-runtime` command. Delayed auto-start on window load and
auto-stop on quit follow user preferences; startup errors appear in the panel's Jobs list.

## Build

```bash
(cd ../../packages/links && npm ci)  # shared link parser, linked as a file dependency
npm ci
npm run check
npm test
npm run build
```

`npm run check` runs TypeScript and HTTP-contract drift checks; `npm test` runs Vitest;
`npm run build` packages `build/unizero.xpi`.

## Release

Published by `.github/workflows/release-zotero-addon.yml` from a clean `main` branch:

```bash
npm run release -- patch # or minor | major
```

A `v*` tag releases both the Zotero add-on and the Obsidian plugin (`scripts/sync-obsidian-version.mjs`
keeps versions locked; plugin tests fail on mismatch). Never tag manually without
regenerating `update.json`.

## Run in Zotero

Copy `scripts/zotero-cmd-default.json` to gitignored `scripts/zotero-cmd.json`, set your
Zotero binary and dev profile, and run `npm run start-watch` (or install
`build/unizero.xpi`). Privileged Zotero APIs, lifecycle, XUL/XHTML, and providers always
require a manual Zotero check.
