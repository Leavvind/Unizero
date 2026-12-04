/**
 * Zotero's item timestamps for Uniconnection (docs/UNICONNECTION.md §4.1): the project
 * canvas's list sorts by when a paper was added or last changed. Read-only.
 */

/** Zotero's UTC SQL timestamp (`2024-05-01 12:00:00`) as epoch milliseconds. */
export function sqlTime(value: unknown): number | undefined {
  const text = String(value || "");
  if (!text) { return; }
  const time = Date.parse(`${text.replace(" ", "T")}Z`);
  return Number.isFinite(time) ? time : undefined;
}
