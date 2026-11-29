/**
 * Row model for the UniZero item-pane section (docs/UNICONNECTION.md §4.1).
 *
 * Pure: it turns the paper-link index's groups for one paper into the section's two
 * lists, and the paper's attachments into the Raw and Canvas buttons it offers.
 * Forward links are the papers this paper's own Raw and Canvas mention; Backward links
 * are the papers whose Raw or Canvas mentions this one, then the Vault notes that do.
 */

import { scopedKey, type MentionGroup, type PaperMention } from "../modules/paperLinkIndex";
import { vaultNoteKey, type VaultNote, type VaultNoteGroup } from "../modules/vaultMentionIndex";

/** What the Raw button does: open it, convert the PDF into one, or nothing to offer. */
export type RawAction = "open" | "convert" | "converting" | "none";
/** What the Canvas button does: open it, or create an empty one first. */
export type CanvasAction = "open" | "create" | "creating";

export interface SectionFiles {
  hasPDF: boolean;
  hasRaw: boolean;
  hasCanvas: boolean;
}

export function fileActions(
  files: SectionFiles,
  busy: { converting?: boolean; creating?: boolean } = {},
): { raw: RawAction; canvas: CanvasAction } {
  // A Raw already there stays openable while a reconversion runs.
  const raw: RawAction = files.hasRaw
    ? "open"
    : busy.converting ? "converting" : files.hasPDF ? "convert" : "none";
  const canvas: CanvasAction = files.hasCanvas ? "open" : busy.creating ? "creating" : "create";
  return { raw, canvas };
}

/** Where a passage is written: a paper's Raw or Canvas, at a line or a card. */
export interface SectionSource {
  libraryID: number;
  itemKey: string;
  attachmentKey: string;
  purpose: "raw" | "canvas";
}

export interface SectionPassage {
  text: string;
  /** `zotero://open-pdf` links written in the same unit. */
  pdf: string[];
  source: SectionSource;
  line: number;
  nodeId?: string;
}

export type SectionRow =
  | { kind: "paper"; key: string; libraryID: number; itemKey: string; count: number; passages: SectionPassage[] }
  | { kind: "note"; key: string; note: VaultNote; count: number; line: number; nodeId?: string };

function passage(mention: PaperMention): SectionPassage {
  return {
    text: mention.text,
    pdf: mention.pdf,
    // The mention is written in the citing paper's Raw or Canvas, in both directions.
    source: {
      libraryID: mention.citing.libraryID,
      itemKey: mention.citing.itemKey,
      attachmentKey: mention.source.attachmentKey,
      purpose: mention.source.purpose,
    },
    line: mention.line,
    ...(mention.nodeId !== undefined ? { nodeId: mention.nodeId } : {}),
  };
}

function paperRows(groups: MentionGroup[]): SectionRow[] {
  return groups.map((group) => ({
    kind: "paper",
    key: scopedKey(group.paper),
    libraryID: group.paper.libraryID,
    itemKey: group.paper.itemKey,
    count: group.mentions.length,
    passages: group.mentions.map(passage),
  }));
}

/** Papers this paper's Raw and Canvas mention, in the index's order (most mentioned first). */
export function forwardRows(references: MentionGroup[]): SectionRow[] {
  return paperRows(references);
}

/** Papers whose Raw or Canvas mentions this one, then the Vault notes that do. */
export function backwardRows(citations: MentionGroup[], notes: VaultNoteGroup[]): SectionRow[] {
  const noteRows: SectionRow[] = notes.map((group) => {
    const first = group.mentions[0];
    return {
      kind: "note",
      key: vaultNoteKey(group.note),
      note: group.note,
      count: group.mentions.length,
      line: first?.line ?? 0,
      ...(first?.nodeId !== undefined ? { nodeId: first.nodeId } : {}),
    };
  });
  return [...paperRows(citations), ...noteRows];
}

/** The collapsed section's header summary: `→ 3 · ← 5`, or nothing when both are empty. */
export function sectionSummary(forward: number, backward: number): string {
  return forward || backward ? `→ ${forward} · ← ${backward}` : "";
}
