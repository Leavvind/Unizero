# Legacy Data Support

UniZero contains a small number of readers for state created by earlier installations.
They are compatibility boundaries, not the organizing model for new code.

| Reader | Supported state | Removal condition |
| --- | --- | --- |
| `apps/zotero-addon/src/modules/migrate.ts` | Older add-on preference prefixes | All relevant profiles have completed the guarded migration |
| `apps/zotero-addon/src/modules/migrate.ts` (`migrateNoteToolsPref`) | The 0.5.17 `noteEditor.tools` switch and the retired `editShortcuts` switch it was carried into; both user values are cleared, since nothing reads them | Profiles have started once on a build that has it; a second run is already a no-op |
| `apps/zotero-addon/src/runtime-client/settings.ts` | `extensions.zominer.*` runtime preferences | All relevant profiles have completed its independent migration |
| `apps/zotero-addon/src/modules/localStorage.ts` | Single-document caches, under the current and older filenames | The one-shot import has run everywhere; it renames its source, so a second run is already a no-op |
| `apps/zotero-addon/src/zotero/conversionAdapter.ts` | Untagged generated attachments with known historical titles | Existing libraries have adopted or intentionally abandoned those artifacts |
| `apps/zotero-addon/src/modules/zomReferences.ts` | Legacy `zominer.references/1` reference envelopes alongside current `unizero.references/2` attachments | Retire only the legacy envelope compatibility after existing libraries have been migrated; the current structured-reference reader remains |
| `apps/mcp-server/src/artifacts.ts` (`loadReferences`) | The same legacy `zominer.references/1` envelopes, read by the MCP server | Retire together with the add-on's legacy envelope reader above |
| `apps/zotero-addon/src/runtime-client/launch.ts` | Explicit legacy `server.py` launch setting | Support for that user-configured launch mode is intentionally ended |
| `apps/zotero-addon/src/zotero/markdownLinkRegistry.ts` | Generated Obsidian URLs whose uid is `unizero-<libraryID>-<itemKey>` | The URL is rewritten to the item key after that paper is successfully reconverted |
| `apps/zotero-addon/src/projects/paperCatalog.ts` | Schema 1 observation indexes, rebuilt once from their observation documents and persisted as schema 2 | Existing catalogs have been read at least once by a build that writes schema 2 |
| `services/paper-runtime/src/unizero_runtime/pipeline/migrations.py` (`REPLACED_MODULES`) | Stored templates that still name the removed `publish.zotero-note`, loaded as `publish.zotero-markdown` | No stored user template names the old module any more |
| `services/paper-runtime/src/unizero_runtime/pipeline/migrations.py` (`_fold_content_modules`) | Stored templates that still name `transform.references`, `transform.markdown-cleanup`, or `export.zotero-tables`, or set Extract's `enable_formula` / `enable_table`, loaded as one `transform.content` with equivalent settings | No stored user template names the old modules any more |
| `apps/obsidian-plugin/src/main.ts` (`loadSettings`) | `canvasLinks`: vault Canvas paths from before a paper's Canvas became a Zotero attachment, kept unread in `data.json` | The user has migrated those Canvas notes |
| `UNIZERO_RUNTIME_HOME` | An existing compatible runtime-state directory | Supported indefinitely as an explicit runtime-home choice |

Rules:

- Do not remove one of these paths as incidental cleanup.
- Keep compatibility branches isolated from normal identity and write paths.
- Display titles may identify an untagged historical artifact only inside the guarded
  adoption code. New artifacts use `unizero:<kind>` tags.
- A retirement change must state which condition was met and how it was verified.

Not every leftover belongs here. The removed Home Project View, Board and Graph left
`<Zotero data dir>/unizero/projects/`, `unizero/graph/` and `unizero/external/` behind.
Nothing reads them any more, so they are inert files, not compatibility paths; the add-on
does not delete them, because Board documents were user-authored. The project canvas
(`src/projects/projectCanvasStore.ts`) uses its own `unizero/project-canvases/` directory
and does not read or migrate old Board documents. Likewise the removed reader **Link to…**
staging left `<Zotero data dir>/unizero/canvas-staging.json` (highlights never written
into a Canvas) behind untouched, and the Obsidian plugin drops the removed online-import
settings (`importLibraryID`, `importCollectionKey`, `importAttachments`) from `data.json`
on load, as it does for other removed features.

Legal provenance is recorded separately in `NOTICE`.
