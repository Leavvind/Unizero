/**
 * Limits of one `POST /vault-mentions` snapshot (docs/UNICONNECTION.md §3). The add-on
 * rejects a body that breaks any of them; the plugin trims its snapshot to fit first,
 * so one odd note never keeps a whole Vault out of Zotero.
 */
export const VAULT_MENTION_LIMITS = {
  /** Mentions in one snapshot. */
  mentions: 50_000,
  /** A mention's evidence-unit text. */
  text: 2_000,
  /** A Vault name, a note's path or title. */
  label: 1_024,
  /** A Vault ID or a Canvas card ID. */
  id: 200,
  /** `zotero://open-pdf` links per mention. */
  pdf: 20,
} as const;
