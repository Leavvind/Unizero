# UniZero Zotero Add-on

The Zotero backend for UniZero: owns Zotero lifecycle, preferences, scholarly-provider
access, item and attachment mutations, the derived relation index, the localhost bridge
used by Obsidian and the MCP server, and the client for the local paper runtime.

## Architecture

| Layer | Path | Role |
| --- | --- | --- |
| Lifecycle | `src/addon.ts`, `src/hooks.ts`, `src/core/` | Startup / shutdown, per-window load and unload, feature registry |
| Features | `src/features/` | Conversion and annotation pipelines |
| Providers and caches | `src/modules/` | Scholarly providers, reference cache shards, relation index (`uniConnection.ts`) |
| Zotero adapters | `src/zotero/` | Every Zotero item / attachment mutation; artifact identity by `unizero:<kind>` tag |
| Paper catalog, project canvases | `src/projects/` | Durable user data under the Zotero data directory |
| Bridge | `src/server/` | `/unizero/v1/*` for Obsidian and MCP ([Bridge contract](../../docs/ARCHITECTURE.md#bridge-contract)) |
| Runtime client | `src/runtime-client/` | `/api/v1` client and launcher for `services/paper-runtime` |
| UI | `src/ui/`, `addon/` | Panel, menus, item-pane section, Uniconnection tab ([UNICONNECTION.md](../../docs/UNICONNECTION.md)) |

**Link a highlight to a paper.** In the PDF reader, right-click a highlight (or several)
and pick a **Link to …** entry: **this paper (Key)**, then the library papers that the
highlight's own author–year citations name (`Cohen and Lou (2012)`, `(Bali et al.,
2021)`), with **all N cited papers** when there are several; a cited paper that is only in
the cached References gets **Open … ↗** for its page instead. **Link to another paper…**
opens a picker with the library papers in the cached References and a search of the library. It never contacts a provider. The highlight is queued for the paper's Canvas, which is created
empty if missing; the Obsidian plugin writes it into the chosen paper's Card in the
Canvas's **Linked papers** Group the next time it runs
([UNICONNECTION.md §8](../../docs/UNICONNECTION.md#8-高亮暂存到-canvas)).

Document conversion and annotation injection need `services/paper-runtime`; everything
else runs inside Zotero alone. File placement and how external dialogs
(`addon/chrome/content/`) are wired:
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
| Highlights linked to a paper, waiting for Obsidian | `<Zotero data dir>/unizero/canvas-staging.json` (not derived: removed only when the plugin confirms it wrote them) |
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
