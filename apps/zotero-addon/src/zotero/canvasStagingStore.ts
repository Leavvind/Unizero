/**
 * Keeps the highlights staged for papers' Canvases until the Obsidian plugin takes
 * them (src/modules/canvasStaging.ts, docs/UNICONNECTION.md §8).
 *
 * The queue is saved as `canvas-staging.json` in the add-on's data folder, so a
 * highlight staged while Obsidian is closed still reaches its Canvas after Zotero
 * restarts. Unlike the Vault mention cache this file is not derived: a request in it
 * is a choice the user made in the reader that no other state records until
 * Obsidian has written it, so it is only ever removed by the plugin's confirmation.
 * Nothing here touches a Zotero item.
 */

import { addonDataDirectory } from "../modules/localStorage";
import { StagingQueue, type StagedHighlight } from "../modules/canvasStaging";
import { isMissingFile } from "../utils/fileState";

const FILE = "canvas-staging.json";

class CanvasStagingStore {
  private readonly queue = new StagingQueue();
  private loading?: Promise<void>;
  /** Bumped by shutdown, so a read still in flight lands nowhere. */
  private generation = 0;
  private writing: Promise<void> = Promise.resolve();

  private path(): string {
    return PathUtils.join(addonDataDirectory(), FILE);
  }

  /** Reads the file once; every other call waits on that read first. */
  private ready(): Promise<void> {
    if (!this.loading) {
      const generation = this.generation;
      this.loading = (async () => {
        try {
          const stored = JSON.parse(String(await IOUtils.readUTF8(this.path())));
          if (generation === this.generation) { this.queue.restore(stored); }
        } catch (error) {
          if (!isMissingFile(error)) { ztoolkit.log("[canvas-staging] queue file unreadable", error); }
        }
      })();
    }
    return this.loading;
  }

  /** Saves run one after another, so an older one can never land last. Rejects when the file was not written. */
  private save(): Promise<void> {
    const value = JSON.stringify(this.queue.toJSON());
    const saving = this.writing.then(async () => {
      const path = this.path();
      await IOUtils.makeDirectory(PathUtils.parent(path)!, { createAncestors: true, ignoreExisting: true });
      await IOUtils.writeUTF8(path, value, { tmpPath: `${path}.tmp` });
    });
    this.writing = saving.catch((error) => { ztoolkit.log("[canvas-staging] queue not saved", error); });
    return saving;
  }

  /** Stage requests (all or none, see StagingQueue.add) and save the queue. */
  public async add(requests: readonly StagedHighlight[]): Promise<void> {
    await this.ready();
    this.queue.add(requests);
    await this.save();
  }

  public async list(limit?: number): Promise<{ requests: StagedHighlight[]; pending: number }> {
    await this.ready();
    return { requests: this.queue.list(limit), pending: this.queue.size };
  }

  /** Forget the confirmed requests and save the queue. */
  public async ack(ids: readonly string[]): Promise<{ removed: number; pending: number }> {
    await this.ready();
    const removed = this.queue.ack(ids);
    if (removed) { await this.save(); }
    return { removed, pending: this.queue.size };
  }

  /** Drop the in-memory copy at shutdown; the file stays for the next start. */
  public shutdown(): void {
    this.generation += 1;
    this.queue.clear();
    this.loading = undefined;
  }
}

/** One queue for the bridge and every window. */
export const canvasStaging = new CanvasStagingStore();
