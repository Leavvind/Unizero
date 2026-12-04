# UniZero Zotero Add-on

The Zotero backend for UniZero: owns Zotero lifecycle, preferences, scholarly providers,
item/attachment mutations, the derived relation index, the localhost bridge for Obsidian
and MCP, and the client for `services/paper-runtime`.

## Architecture

| Layer | Path | Role |
| --- | --- | --- |
| Lifecycle | `src/addon.ts`, `src/hooks.ts`, `src/core/` | Startup/shutdown, per-window load/unload, feature registry |
| Features | `src/features/` | Conversion and annotation pipelines |
| Providers & caches | `src/modules/` | Scholarly providers, reference cache shards, relation index (`uniConnection.ts`) |
| Zotero adapters | `src/zotero/` | All item/attachment mutations; artifact identity via `unizero:<kind>` tags |
| Catalog & canvases | `src/projects/` | Paper catalog and project canvas persistence |
| Bridge | `src/server/` | `/unizero/v1/*` for Obsidian and MCP ([Bridge contract](../../docs/ARCHITECTURE.md#bridge-contract)) |
| Runtime client | `src/runtime-client/` | `/api/v1` client and launcher for `services/paper-runtime` |
| UI | `src/ui/`, `addon/` | Panel, menus, item-pane section, Uniconnection tab, reader **Link to…** staging ([UNICONNECTION.md](../../docs/UNICONNECTION.md)) |

Document conversion and annotation injection require `services/paper-runtime`; everything
else runs inside Zotero alone. See
[PROJECT_STRUCTURE.md](../../docs/PROJECT_STRUCTURE.md#zotero-data-plane-bridge-and-runtime)
and [Zotero constraints](../../AGENTS.md#zotero-constraints) for file placement and
external dialog wiring.

## Stored state

| State | Location | Notes |
| --- | --- | --- |
| Provider caches | `<dataDir>/unizero/cache/` | Per-item shard tree (small bounded LRU in memory) |
| Paper catalog | `<dataDir>/unizero/literature/` | Write-only snapshots and observations |
| Project canvases | `<dataDir>/unizero/project-canvases/` | User-authored canvas JSONs |
| Obsidian URL bindings | `<dataDir>/unizero/markdown-links/<libraryID>.json` | Preserved across reconversion |
| Extracted bibliography | Owned attachment (`unizero:references`) | `ZoMiner References` JSON |
| Citation excerpts | Child note (`unizero:excerpts`) | On the citing paper |
| Vault mentions cache | `<dataDir>/unizero/vault-mentions.json` | Derived snapshot pushed by Obsidian |
| Staged reader highlights | `<dataDir>/unizero/canvas-staging.json` | User queue cleared only on Obsidian ack ([UNICONNECTION.md §8](../../docs/UNICONNECTION.md#8-高亮暂存到-canvas)) |
| Preferences | Zotero pref branch | Defaults in `addon/prefs.js` |

The relation index (`UniConnection`) is memory-only. Empty Citations responses are cached
for 24h only when at least one provider responded normally.

## Runtime connection

Talks to `/api/v1` on `127.0.0.1`. Launch resolution (`src/runtime-client/launch.ts`)
checks: configured server script → configured Python → `PATH` Python importing
`unizero_runtime` → `unizero-runtime` CLI. Delayed auto-start and auto-stop follow user
preferences; startup errors appear in the panel's Jobs list.

## Build

```bash
(cd ../../packages/links && npm ci)  # shared link parser (local file dependency)
npm ci
npm run check
npm test
npm run build
```

`npm run check` runs TypeScript and HTTP-contract drift checks; `npm test` runs Vitest;
`npm run build` packages `build/unizero.xpi`.

## Release

Run from a clean `main` branch (published by `.github/workflows/release-zotero-addon.yml`):

```bash
npm run release -- patch # or minor | major
```

A `v*` tag ships both the Zotero add-on and Obsidian plugin with locked versions
(`scripts/sync-obsidian-version.mjs`). Never tag manually without regenerating
`update.json`.

## Run in Zotero

Copy `scripts/zotero-cmd-default.json` to gitignored `scripts/zotero-cmd.json`, configure
your Zotero binary and dev profile, and run `npm run start-watch` (or install
`build/unizero.xpi`). Privileged Zotero APIs, lifecycle, XUL/XHTML, and providers require
a manual check in Zotero.
