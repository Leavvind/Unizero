/**
 * DOM and string helpers shared by the add-on's XHTML views (Uniconnection, the
 * item-pane section, Project Canvas). Zotero's panes are XHTML documents, so every
 * element is created in the XHTML namespace.
 */

import { getString } from "../utils/locale";

export const XHTML = "http://www.w3.org/1999/xhtml";

export function create<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = doc.createElementNS(XHTML, tag) as HTMLElementTagNameMap[K];
  if (className) { element.className = className; }
  if (text !== undefined) { element.textContent = text; }
  return element;
}

export type Localize = (key: string, fallback: string, args?: Record<string, unknown>) => string;

/**
 * Strings `<prefix>-<key>` from the add-on's FTL, falling back to `fallback` (with
 * `{ $name }` placeholders filled from `args`) when the string is missing.
 */
export function localizer(prefix: string): Localize {
  return (key, fallback, args) => {
    const id = `${prefix}-${key}`;
    let value: string | undefined;
    try {
      value = args ? getString(id, { args }) : getString(id);
    } catch {
      value = undefined;
    }
    if (value && !value.endsWith(id)) { return value; }
    return fallback.replace(/\{ \$(\w+) \}/g, (_, name: string) => String(args?.[name] ?? ""));
  };
}
