/** A library item as the row UniZero's panes list it. Read-only. */

export interface LibraryHit {
  libraryID: number;
  itemKey: string;
  itemID: number;
  title: string;
  authors: string[];
  year?: string;
  type?: string;
}

function field(item: Zotero.Item, name: string): string {
  try {
    return String(item.getField(name as any) || "").trim();
  } catch {
    return "";
  }
}

/** A library item as a search hit (also used for rows that only have excerpts). */
export function libraryHit(item: Zotero.Item): LibraryHit {
  return {
    libraryID: item.libraryID,
    itemKey: String(item.key),
    itemID: item.id,
    title: field(item, "title"),
    authors: item.getCreators()
      .map((creator) => [creator.firstName, creator.lastName]
        .map((part) => String(part || "").trim()).filter(Boolean).join(" "))
      .filter(Boolean),
    year: field(item, "date").match(/\d{4}/)?.[0],
    type: Zotero.ItemTypes.getName(item.itemTypeID),
  };
}
