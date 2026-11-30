/**
 * Reads papers' Raw and Canvas attachments into the paper-link index
 * (docs/UNICONNECTION.md §3).
 *
 * Obsidian edits these files without Zotero hearing of it, so the index is refreshed
 * when Uniconnection opens, is reselected or reloads: every Raw and Canvas is listed through the
 * same read-only discovery as the bridge, its version, size and modification time are
 * checked, and only a file whose fingerprint changed is read and parsed again.
 * Read-only: nothing is written to an attachment, a note, or the cache.
 */

import { isPaperNotePurpose, scanCanvasLinks, scanDocumentLinks } from "@unizero/links";
import { PaperLinkIndex, sourceKey, type PaperNote } from "../modules/paperLinkIndex";
import { linkSourceLibraries, listLinkSources, type LinkSource } from "./linkSources";

/** Files parsed between two yields to the event loop. */
const READS_PER_SLICE = 8;
/** Files stat'ed at once while looking for changed ones. */
const STATS_PER_SLICE = 16;

export interface PaperLinkRefresh {
  /** Raw and Canvas attachments found. */
  sources: number;
  /** Of those, how many were read and parsed this time (the rest were unchanged). */
  read: number;
  /** Attachments whose file is not on this computer. */
  unavailable: number;
  /** Attachments that could not be read or parsed. */
  failed: number;
}

function paperNote(source: LinkSource): PaperNote | undefined {
  if (!isPaperNotePurpose(source.purpose)) { return; }
  return {
    libraryID: source.libraryID,
    itemKey: source.itemKey,
    attachmentKey: source.attachmentKey,
    purpose: source.purpose,
    title: source.title,
  };
}

const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

class PaperLinks {
  public readonly index = new PaperLinkIndex();
  private running?: { generation: number; pass: Promise<PaperLinkRefresh> };
  private generation = 0;

  /**
   * Bring the index up to date with the files. Concurrent callers share one pass. A
   * caller whose pass was cut short by clear() waits for the next one, so nobody
   * reads the index while it is being refilled.
   */
  public async refresh(): Promise<PaperLinkRefresh> {
    while (true) {
      const generation = this.generation;
      if (this.running?.generation !== generation) {
        const running = {
          generation,
          pass: this.run(generation).finally(() => {
            if (this.running === running) { this.running = undefined; }
          }),
        };
        this.running = running;
      }
      const report = await this.running!.pass;
      if (generation === this.generation) { return report; }
    }
  }

  /** Forget everything; the next refresh reads every file again. */
  public clear(): void {
    this.generation += 1;
    this.running = undefined;
    this.index.clear();
  }

  private async run(generation: number): Promise<PaperLinkRefresh> {
    const listed = await listLinkSources(linkSourceLibraries());
    const report: PaperLinkRefresh = { sources: 0, read: 0, unavailable: 0, failed: 0 };
    const keep = new Set<string>();
    const present: Array<{ source: LinkSource & { path: string }; note: PaperNote }> = [];
    for (const source of listed) {
      const note = paperNote(source);
      if (!note) { continue; }
      report.sources += 1;
      if (!source.available || !source.path) {
        // Its links are unknown here; it is not listed, so it holds none.
        report.unavailable += 1;
        continue;
      }
      keep.add(sourceKey(note));
      present.push({ source: source as LinkSource & { path: string }, note });
    }
    // Most files are unchanged, so the stats dominate a refresh: run them in parallel slices.
    for (let start = 0; start < present.length; start += STATS_PER_SLICE) {
      if (generation !== this.generation) { return report; }
      const slice = present.slice(start, start + STATS_PER_SLICE);
      const stats = await Promise.allSettled(slice.map(({ source }) => IOUtils.stat(source.path)));
      for (const [index, { source, note }] of slice.entries()) {
        if (generation !== this.generation) { return report; }
        const stat = stats[index];
        if (stat.status === "rejected") {
          this.index.fail(note, String((stat.reason as Error)?.message || stat.reason));
          continue;
        }
        const time = Number(stat.value.lastModified) || undefined;
        const fingerprint = `${source.version}|${stat.value.size}|${stat.value.lastModified}`;
        if (this.index.fingerprint(note) === fingerprint) { continue; }
        try {
          const text = String(await IOUtils.readUTF8(source.path));
          if (generation !== this.generation) { return report; }
          const links = source.format === "canvas" ? scanCanvasLinks(text) : scanDocumentLinks(text);
          this.index.put(note, fingerprint, links, time);
        } catch (error) {
          if (generation !== this.generation) { return report; }
          this.index.fail(note, String((error as Error)?.message || error));
        }
        report.read += 1;
        if (report.read % READS_PER_SLICE === 0) { await pause(); }
      }
    }
    if (generation !== this.generation) { return report; }
    this.index.retain(keep);
    report.failed = this.index.failures().length;
    return report;
  }
}

/** One index for every window; memory only, cleared when the add-on shuts down. */
export const paperLinks = new PaperLinks();
