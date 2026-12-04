/**
 * Takes the highlights staged in Zotero's reader (`Uniconnection: Link to paper…`)
 * from the bridge and writes them into their papers' Canvases
 * (docs/UNICONNECTION.md §8). Zotero cannot write a Canvas that Obsidian may have
 * open, so it keeps each request until this confirms it.
 *
 * The Canvas is always the source paper's own (`unizero:canvas`, found through
 * `/artifacts`), never the one last active. An open Canvas is changed through its
 * runtime, so its view, undo history, and save stay Obsidian's; a closed one is
 * edited on disk. Neither steals focus. A request is confirmed only after its
 * highlight is in its Card (or was already there), so a failure, a closed Zotero,
 * or a plugin unloaded midway leaves it to the next pass.
 */

import { Notice } from "obsidian";
import { readFile, writeFile } from "fs/promises";
import type UnizeroPlugin from "../main";
import { BridgeError, type BridgeStagedHighlight } from "../bridge";
import { normalizeLocalPath } from "../externalIndex";
import { paperLabel } from "../linkTarget";
import type { CanvasRuntime, CanvasView } from "./canvasCard";
import { applyStaging, stagingEntry, type StagingEntry, type StagingOutcome } from "./stagingArea";
import type { PaperRef } from "@unizero/links";

/** While Zotero answers: often enough that a highlight shows up while the user still reads. */
const ACTIVE_DELAY = 4000;
/** Right after a full page was taken and more are waiting. */
const BACKLOG_DELAY = 250;
/** Zotero not running: back off, so a closed Zotero costs next to nothing. */
const OFFLINE_DELAYS = [15000, 30000, 60000];
/** An add-on without staging; asked again now and then, in case it is updated. */
const UNSUPPORTED_DELAY = 5 * 60000;
const ERROR_DELAY = 30000;
const PAGE = 50;

/** The Canvas changed under a write; the next pass reads it again. */
class RetryLater extends Error {}

type CanvasTarget =
  | { state: "open"; canvas: CanvasRuntime }
  | { state: "loading" }
  | { state: "closed" };

export class CanvasStagingSync {
  private timer: number | null = null;
  private stopped = false;
  private running = false;
  private failures = 0;
  /** Papers whose waiting Canvas was announced, so a Canvas that has to wait is reported once. */
  private readonly reported = new Set<string>();

  constructor(private readonly plugin: UnizeroPlugin) {}

  start(): void {
    this.schedule(1000);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) { window.clearTimeout(this.timer); }
    this.timer = null;
  }

  /** Ask Zotero now rather than at the next pass. */
  pollNow(): Promise<void> {
    if (this.running || this.stopped) { return Promise.resolve(); }
    if (this.timer !== null) { window.clearTimeout(this.timer); }
    this.timer = null;
    return this.poll();
  }

  private schedule(delay: number): void {
    if (this.stopped) { return; }
    if (this.timer !== null) { window.clearTimeout(this.timer); }
    this.timer = window.setTimeout(() => {
      this.timer = null;
      void this.poll();
    }, delay);
  }

  private async poll(): Promise<void> {
    this.running = true;
    let next = ACTIVE_DELAY;
    try {
      const page = await this.plugin.bridge.canvasStaging(PAGE);
      this.failures = 0;
      if (this.stopped || !page.requests.length) { return; }
      const done = await this.write(page.requests);
      if (this.stopped || !done.length) { return; }
      const { pending } = await this.plugin.bridge.ackCanvasStaging(done);
      if (pending > 0 && done.length === page.requests.length) { next = BACKLOG_DELAY; }
    } catch (error) {
      if (error instanceof BridgeError && error.status === 404) {
        next = UNSUPPORTED_DELAY;
      } else if (error instanceof BridgeError && error.status === 0) {
        next = OFFLINE_DELAYS[Math.min(this.failures, OFFLINE_DELAYS.length - 1)];
        this.failures += 1;
      } else {
        console.error("UniZero: staged highlights", error);
        next = ERROR_DELAY;
      }
    } finally {
      this.running = false;
      this.schedule(next);
    }
  }

  /** Write every source paper's requests into its Canvas; returns the ids now in place. */
  private async write(requests: readonly BridgeStagedHighlight[]): Promise<string[]> {
    const bySource = new Map<string, BridgeStagedHighlight[]>();
    for (const request of requests) {
      const key = `${request.source.libraryID}/${request.source.itemKey}`;
      bySource.set(key, [...(bySource.get(key) ?? []), request]);
    }
    const done: string[] = [];
    for (const [key, group] of bySource) {
      if (this.stopped) { break; }
      try {
        done.push(...await this.writeSource(key, group));
      } catch (error) {
        if (error instanceof RetryLater) { continue; }
        console.error("UniZero: staged highlights for", key, error);
        this.reportOnce(key, `UniZero: could not add highlights to the Canvas of ${paperLabel(group[0].source)}; see the developer console.`);
      }
    }
    return done;
  }

  private async writeSource(key: string, requests: BridgeStagedHighlight[]): Promise<string[]> {
    const source: PaperRef = { libraryID: requests[0].source.libraryID, itemKey: requests[0].source.itemKey };
    const label = paperLabel(requests[0].source);
    const entries: StagingEntry[] = [];
    const ids: string[] = [];
    for (const request of requests) {
      try {
        entries.push(stagingEntry(request));
        ids.push(request.id);
      } catch (error) {
        // Malformed beyond use: confirmed, so it does not wait forever.
        console.warn("UniZero: dropping a malformed staged highlight", request, error);
        ids.push(request.id);
      }
    }

    const files = await this.plugin.bridge.artifacts(source);
    const canvas = files.artifacts.find((artifact) => artifact.kind === "canvas");
    if (!canvas?.path) {
      this.reportOnce(key, `UniZero: highlights for the Canvas of ${label} wait until its file is on this computer.`);
      return [];
    }

    const target = canvasTarget(this.plugin, canvas.path);
    let outcome: StagingOutcome;
    if (target.state === "loading") { return []; }
    if (target.state === "open") {
      const runtime = target.canvas;
      if (!runtime.getData || !runtime.setData) {
        this.reportOnce(key, `UniZero: this version of Canvas cannot take highlights while the Canvas of ${label} is open; close it to let them in.`);
        return [];
      }
      outcome = applyStaging(runtime.getData(), source, entries);
      if (outcome.changed) {
        runtime.setData(outcome.data);
        runtime.pushHistory?.(runtime.getData?.() ?? outcome.data);
        runtime.requestSave?.();
      }
    } else {
      outcome = await this.writeFile(canvas.path, source, entries);
      if (outcome.changed) { void this.plugin.externalIndex?.refreshPath(canvas.path); }
    }

    this.reported.delete(key);
    if (outcome.added) {
      new Notice(`UniZero: ${outcome.added === 1 ? "a highlight" : `${outcome.added} highlights`} added to the Canvas of ${label}.`);
    }
    return ids;
  }

  /** Edit a closed Canvas on disk, keeping every field it has; never one that changed or opened meanwhile. */
  private async writeFile(path: string, source: PaperRef, entries: StagingEntry[]): Promise<StagingOutcome> {
    const before = await readFile(path, "utf8");
    const parsed = before.trim() ? JSON.parse(before) as unknown : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) { throw new Error(`${path} is not a Canvas`); }
    const file = parsed as Record<string, unknown>;
    const data = {
      ...file,
      nodes: Array.isArray(file.nodes) ? file.nodes : [],
      edges: Array.isArray(file.edges) ? file.edges : [],
    } as Parameters<typeof applyStaging>[0];
    const outcome = applyStaging(data, source, entries);
    if (!outcome.changed) { return outcome; }
    if (canvasTarget(this.plugin, path).state !== "closed" || await readFile(path, "utf8") !== before) {
      throw new RetryLater();
    }
    // Obsidian's own Canvas formatting.
    await writeFile(path, JSON.stringify(outcome.data, null, "\t"), "utf8");
    return outcome;
  }

  private reportOnce(key: string, message: string): void {
    if (this.reported.has(key)) { return; }
    this.reported.add(key);
    new Notice(message, 8000);
  }
}

/**
 * The open view of the Canvas at `path`. Obsidian addresses a file outside the Vault
 * as `file:<path>`. A view still loading is neither open nor closed: writing its
 * file now could be read before or after, so it waits for the next pass.
 */
function canvasTarget(plugin: UnizeroPlugin, path: string): CanvasTarget {
  const wanted = normalizeLocalPath(path);
  for (const leaf of plugin.app.workspace.getLeavesOfType("canvas")) {
    const view = leaf.view as CanvasView & { file?: { path: string } | null };
    const file = view.file?.path;
    if (!file || normalizeLocalPath(file) !== wanted) { continue; }
    return view.canvas ? { state: "open", canvas: view.canvas } : { state: "loading" };
  }
  return { state: "closed" };
}
