/**
 * Keeps the highlights staged for papers' Canvases until the Obsidian plugin takes
 * them (src/modules/canvasStaging.ts, docs/UNICONNECTION.md §8).
 *
 * The queue is saved as `canvas-staging.json` in the add-on's data folder, so a
 * highlight staged while Obsidian is closed still reaches its Canvas after Zotero
 * restarts. Unlike the Vault mention cache this file is not derived: a request in it
 * is a choice the user made in the reader that no other state records until
 * Obsidian has written it, so it is only ever removed by the plugin's confirmation.
 * A file that cannot be read is therefore never overwritten: it is set aside as
 * `canvas-staging.json.unreadable-<time>` first, and if even that fails, staging is
 * refused until Zotero restarts. Nothing here touches a Zotero item.
 */

import { addonDataDirectory } from "../modules/localStorage";
import { StagingError, StagingQueue, type StagedHighlight } from "../modules/canvasStaging";
import { isMissingFile } from "../utils/fileState";

const FILE = "canvas-staging.json";

class CanvasStagingStore {
  private readonly queue = new StagingQueue();
  private loading?: Promise<void>;
  /** Set when the file could be neither read nor set aside: saving would overwrite it. */
  private unreadable = false;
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
          if (!isMissingFile(error) && generation === this.generation) { await this.setAside(error); }
        }
      })();
    }
    return this.loading;
  }

  /** Move an unreadable queue file out of the way, so the next save cannot overwrite it. */
  private async setAside(error: unknown): Promise<void> {
    const path = this.path();
    const aside = `${path}.unreadable-${Date.now()}`;
    try {
      await IOUtils.move(path, aside, { noOverwrite: true });
      ztoolkit.log(`[canvas-staging] queue file unreadable; kept as ${aside}`, error);
    } catch (moveError) {
      this.unreadable = true;
      ztoolkit.log("[canvas-staging] queue file unreadable and could not be set aside; staging is off", error, moveError);
    }
  }

  private assertWritable(): void {
    if (this.unreadable) {
      throw new StagingError(`The staging queue ${this.path()} cannot be read; move it away and restart Zotero to stage highlights again.`);
    }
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

  /** Throws when the requests could not be staged now (queue full or unreadable), before anything else is done. */
  public async assertRoom(requests: readonly StagedHighlight[]): Promise<void> {
    await this.ready();
    this.assertWritable();
    this.queue.assertRoom(requests.map((request) => request.id));
  }

  /** Stage requests (all or none, see StagingQueue.add) and save the queue. */
  public async add(requests: readonly StagedHighlight[]): Promise<void> {
    await this.ready();
    this.assertWritable();
    this.queue.add(requests);
    await this.save();
  }

  /** The oldest requests, leaving out the source papers in `skip`; `pending` counts all. */
  public async list(limit?: number, skip?: ReadonlySet<string>): Promise<{ requests: StagedHighlight[]; pending: number }> {
    await this.ready();
    return { requests: this.queue.list(limit, skip), pending: this.queue.size };
  }

  /** Forget the confirmed requests and save the queue. */
  public async ack(ids: readonly string[]): Promise<{ removed: number; pending: number }> {
    await this.ready();
    if (this.unreadable) { return { removed: 0, pending: this.queue.size }; }
    const removed = this.queue.ack(ids);
    if (removed) { await this.save(); }
    return { removed, pending: this.queue.size };
  }

  /** Drop the in-memory copy at shutdown; the file stays for the next start. */
  public shutdown(): void {
    this.generation += 1;
    this.queue.clear();
    this.loading = undefined;
    this.unreadable = false;
  }
}

/** One queue for the bridge and every window. */
export const canvasStaging = new CanvasStagingStore();
