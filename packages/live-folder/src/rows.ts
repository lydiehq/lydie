import type { PeerDocument } from "@lydie/bridge-fs/browser";
import type { TextConflict } from "@lydie/markdown";

import type { Pages } from "./pages.ts";

// What a device knows of one document of its folder.
export type Row =
  // As the folder and the workspace last agreed on it.
  | { kind: "shared"; document: PeerDocument }
  // On its way from the workspace into the folder, which has `document` (null: nothing) or `coming`.
  | { kind: "coming"; document: PeerDocument | null; coming: PeerDocument }
  // Deleted for good here, while it is in the others' trash.
  | { kind: "emptied" }
  // The device may no longer read the page. `document`: the last it had of it; `left`: its file
  // is in the trash, where it stays unless the page comes back.
  | { kind: "taken"; document: PeerDocument; left: boolean }
  // Only on this device: the copy of an edit to a page it may not edit, a page the workspace did not
  // take, or one it may not place (tried again when it may).
  | { kind: "local"; why: "copy" | "refused" | "unplaced" };

// An edit to a page that the workspace does not have and that is still to be kept beside it.
export type Owed = { id: string; text: string; conflicts: TextConflict[] };

const ROW = "folder:row:";
const OWED = "folder:owed:";
const ENDED = "folder:ended";
const FRESH = "folder:fresh";

// What a first copy has just written into the folder.
export function keepFirst(pages: Pages, agreed: ReadonlyMap<string, PeerDocument>): void {
  for (const prefix of [ROW, OWED])
    for (const key of pages.kept(prefix).keys()) pages.keep(key, null);
  for (const [id, document] of agreed) {
    const row: Row = { kind: "shared", document };
    pages.keep(ROW + id, JSON.stringify(row));
  }
  pages.keep(FRESH, "1");
  pages.keep(ENDED, "1");
}

// The rows and owed edits of a folder, stored by `Pages.keep` in one write with the changes made to pages.
export class Rows {
  private readonly rows = new Map<string, Exclude<Row, { kind: "coming" }>>();
  readonly owed = new Map<string, Owed>();
  // What an earlier run was bringing into the folder when it ended.
  readonly interrupted = new Map<string, Row & { kind: "coming" }>();

  // Whether the last run stored all it knew. If not, what is missing from the folder may have been put
  // there after the last thing stored.
  readonly isComplete: boolean;

  constructor(private readonly pages: Pages) {
    this.isComplete = pages.kept(ENDED).size > 0;
    pages.keep(ENDED, null);
    const [rows, owed] = [pages.kept(ROW), pages.kept(OWED)];
    for (const [key, value] of rows) {
      const id = key.slice(ROW.length);
      const row = JSON.parse(value) as Row;
      if (row.kind !== "coming") {
        this.rows.set(id, row);
        continue;
      }
      this.interrupted.set(id, row);
      if (row.document) this.rows.set(id, { kind: "shared", document: row.document });
    }
    for (const [key, value] of owed) {
      this.owed.set(key.slice(OWED.length), JSON.parse(value) as Owed);
    }
  }

  // Whether the folder was filled and not opened since: its index has sort keys of its own.
  get isFresh(): boolean {
    return this.pages.kept(FRESH).size > 0;
  }

  ordered(): void {
    if (this.isFresh) this.pages.keep(FRESH, null);
  }

  get(id: string) {
    return this.rows.get(id);
  }

  has(id: string): boolean {
    return this.rows.has(id);
  }

  ids() {
    return this.rows.keys();
  }

  [Symbol.iterator]() {
    return this.rows.entries();
  }

  set(id: string, row: Exclude<Row, { kind: "coming" }> | null): void {
    if (row) this.rows.set(id, row);
    else this.rows.delete(id);
    this.pages.keep(ROW + id, row && JSON.stringify(row));
  }

  // Only what is stored changes: this run knows whether it lands.
  coming(document: PeerDocument): void {
    const row: Row = { kind: "coming", document: this.agreedOn(document.id), coming: document };
    this.pages.keep(ROW + document.id, JSON.stringify(row));
  }

  // Stores a row again as it is.
  settle(id: string): void {
    this.set(id, this.rows.get(id) ?? null);
  }

  // The run ends, and everything it knows is stored.
  end(): void {
    this.pages.keep(ENDED, "1");
  }

  agreedOn(id: string): PeerDocument | null {
    const row = this.rows.get(id);
    return row?.kind === "shared" ? row.document : null;
  }

  // `key`: of what this one takes the place of.
  owe(owed: Owed, key: string = crypto.randomUUID()): string {
    this.owed.set(key, owed);
    this.pages.keep(OWED + key, JSON.stringify(owed));
    return key;
  }

  paid(key: string): void {
    this.owed.delete(key);
    this.pages.keep(OWED + key, null);
  }
}

// How many lines two texts do not share.
function distance(a: string | null, b: string | null): number {
  if (a === null || b === null) return a === b ? 0 : Infinity;
  const count = new Map<string, number>();
  for (const line of a.split("\n")) count.set(line, (count.get(line) ?? 0) + 1);
  for (const line of b.split("\n")) count.set(line, (count.get(line) ?? 0) - 1);
  return [...count.values()].reduce((sum, n) => sum + Math.abs(n), 0);
}

// What the folder had before another program went on from it (`now`): the interrupted change may have
// landed or not, and that program's own changes are on top of either.
export function landedOf(
  { document, coming }: Row & { kind: "coming" },
  now: PeerDocument,
): PeerDocument {
  if (!document) return coming;
  const { id, parentId, title, sortKey, trashed } = now;
  const has = <K extends keyof PeerDocument>(key: K) =>
    (JSON.stringify(now[key]) === JSON.stringify(coming[key]) ? coming : document)[key];
  const isCloser = distance(coming.text, now.text) < distance(document.text, now.text);
  const out: PeerDocument = {
    id,
    parentId: has("parentId") === parentId ? parentId : document.parentId,
    title: has("title") === title ? title : document.title,
    sortKey: has("sortKey") === sortKey ? sortKey : document.sortKey,
    trashed: has("trashed") === trashed ? trashed : document.trashed,
    text: isCloser ? coming.text : document.text,
  };
  const database = has("database");
  if (database !== undefined) out.database = database;
  return out;
}
