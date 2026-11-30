/**
 * User-authored project canvases (docs/UNICONNECTION.md §4.3), one JSON file each:
 *
 *   <dataDir>/unizero/project-canvases/<canvasID>.json
 *
 * These are the user's own work, not derived state: a file this build cannot read is
 * left in place and reported, never overwritten or deleted. The directory is separate
 * from the retired Board's `unizero/projects/` (docs/LEGACY_SUPPORT.md).
 */

import { config } from "../../package.json";
import { isMissingFile } from "../utils/fileState";
import { SerialQueue } from "../utils/serialQueue";
import {
  emptyCanvasDocument,
  isCanvasID,
  parseCanvasDocument,
  type ProjectCanvasDocument,
} from "./projectCanvasModel";

export interface CanvasListing {
  canvases: ProjectCanvasDocument[];
  /** Files present but unreadable (another build's schema, damaged JSON). */
  unreadable: string[];
}

function defaultDataDirectory(): string {
  const dir = (Zotero as any).DataDirectory?.dir;
  if (typeof dir === "string" && dir) { return dir; }
  return Zotero.getTempDirectory().parent.path;
}

function randomID(): string {
  const values = new Uint8Array(12);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(values);
    return `canvas_${Array.from(values, (value) => value.toString(16).padStart(2, "0")).join("")}`;
  }
  const fallback = (Zotero.Utilities as any)?.randomString?.(24, "0123456789abcdef");
  if (fallback) { return `canvas_${String(fallback)}`; }
  throw new Error("A secure ID generator is unavailable");
}

export class ProjectCanvasStore {
  private readonly queue = new SerialQueue();

  public constructor(private readonly root: string) {}

  public async list(): Promise<CanvasListing> {
    await this.queue.settled();
    let paths: string[];
    try {
      paths = await IOUtils.getChildren(this.root) as string[];
    } catch (error) {
      if (isMissingFile(error)) { return { canvases: [], unreadable: [] }; }
      throw error;
    }
    const canvases: ProjectCanvasDocument[] = [];
    const unreadable: string[] = [];
    for (const path of paths.filter((each) => each.endsWith(".json")).sort()) {
      const name = PathUtils.filename(path);
      try {
        const document = parseCanvasDocument(JSON.parse(await IOUtils.readUTF8(path) as string));
        if (document && `${document.id}.json` === name) { canvases.push(document); } else { unreadable.push(name); }
      } catch (error) {
        if (!isMissingFile(error)) { unreadable.push(name); }
      }
    }
    canvases.sort((left, right) => right.updatedAt - left.updatedAt || left.name.localeCompare(right.name));
    return { canvases, unreadable };
  }

  public async create(name: string): Promise<ProjectCanvasDocument> {
    const document = emptyCanvasDocument(randomID(), name, Date.now());
    await this.save(document);
    return document;
  }

  public async save(document: ProjectCanvasDocument): Promise<void> {
    if (!isCanvasID(document.id)) { throw new Error(`Invalid canvas ID: ${document.id}`); }
    // A plain JSON copy: the add-on's sandbox has no structuredClone.
    const copy = JSON.parse(JSON.stringify(document)) as ProjectCanvasDocument;
    await this.queue.run(async () => {
      await IOUtils.makeDirectory(this.root, { createAncestors: true, ignoreExisting: true });
      const path = this.path(copy.id);
      await IOUtils.writeUTF8(path, JSON.stringify(copy), { tmpPath: `${path}.tmp` });
    });
  }

  /** Removes one canvas file; the caller has asked the user first. */
  public async remove(id: string): Promise<void> {
    if (!isCanvasID(id)) { return; }
    await this.queue.run(() => IOUtils.remove(this.path(id), { ignoreAbsent: true }));
  }

  private path(id: string): string {
    return PathUtils.join(this.root, `${id}.json`);
  }
}

let store: ProjectCanvasStore | undefined;

export function projectCanvasStore(): ProjectCanvasStore {
  store ||= new ProjectCanvasStore(PathUtils.join(defaultDataDirectory(), config.addonRef, "project-canvases"));
  return store;
}
