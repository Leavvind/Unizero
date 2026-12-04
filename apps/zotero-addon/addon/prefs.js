pref("extensions.zotero.__addonRef__.enable", true);

// Marks the one-time migration of settings from the pre-UniZero addonRefs
// (zoference / zoteroreference); see src/modules/migrate.ts.
pref("extensions.zotero.__addonRef__.legacyPrefsMigrated", false);

pref("extensions.zotero.__addonRef__.isShowTip", true);

pref("extensions.zotero.__addonRef__.arXivInfoIndex", 0);
pref("extensions.zotero.__addonRef__.DOIInfoIndex", 0);
pref("extensions.zotero.__addonRef__.TitleInfoIndex", 0);
// On by default: the references themselves never change, while re-fetching them
// costs hundreds of enrichment requests.
pref("extensions.zotero.__addonRef__.saveAPIReferences", true);
pref("extensions.zotero.__addonRef__.saveCitations", true);

pref("extensions.zotero.__addonRef__.notInLibarayOpacity", "1");

// Width in px of the paper drawer beside Uniconnection's project canvas; dragging its
// edge sets it (kept between 280 and 960, and narrower when the window is).
pref("extensions.zotero.__addonRef__.uniconnection.drawerWidth", 420);

// Semantic Scholar API key. Anonymous calls are capped near 1 rps and often 429;
// a key raises the quota considerably.
pref("extensions.zotero.__addonRef__.semanticScholar.apiKey", "");

// ---- Paper runtime (local Python service) ----
// Marks the one-time migration from ZoMiner's extensions.zominer.*; see
// src/runtime-client/settings.ts.
pref("extensions.zotero.__addonRef__.legacyRuntimePrefsMigrated", false);

// Leave empty to auto-detect: try each interpreter on PATH and take the first one
// with mineru installed.
pref("extensions.zotero.__addonRef__.runtime.pythonPath", "");
// No default: the runtime is not shipped with the add-on yet, so only the user can
// supply this path.
pref("extensions.zotero.__addonRef__.runtime.serverScript", "");
pref("extensions.zotero.__addonRef__.runtime.port", 23300);
pref("extensions.zotero.__addonRef__.runtime.autoStart", true);
// Applies only to processes the add-on started itself; a service the user launched
// manually is unaffected by closing Zotero.
pref("extensions.zotero.__addonRef__.runtime.autoStopOnQuit", true);

// Alongside the linked MD attachment, keep a read-only copy in Zotero storage so it
// travels with Zotero sync.
pref("extensions.zotero.__addonRef__.conversion.mdSnapshot", true);

// Template used when a conversion names none (Obsidian, the MCP server, the item
// menu while the runtime is stopped). Journal Papers publishes Raw under the item.
pref("extensions.zotero.__addonRef__.conversion.defaultTemplate", "paper-to-markdown");
