import { withId } from "@lydie/bridge-fs/browser";
import type { AttachedPeer, PeerDocument, PeerFolder, Vault } from "@lydie/bridge-fs/browser";
import {
  applyFile,
  fromFile,
  setFolder,
  setTitle,
  stableJson,
  treePlacement,
  writeDatabase,
} from "@lydie/relay";
import type { FileChange, Place, Placement, SyncClient } from "@lydie/relay";

import type { Agreed } from "./materialise.ts";
import { Workspace } from "./workspace.ts";

export type FolderPeerOptions = {
  vault: Vault;
  client: SyncClient;
  // Where pages sit. Default: the workspace's tree document.
  placement?: Placement;
  // What `materialise` wrote into the folder. Without it, everything in the folder is new here.
  agreed?: Agreed;
  onError?: (error: unknown) => void;
};

type State =
  | { kind: "idle" }
  // `again`: something changed since this run last looked.
  | { kind: "running"; again: boolean; done: Promise<void> }
  | { kind: "stopped" };

// Rounds of one turn on the bridge's queue: more means the folder and the workspace keep
// changing, and others get their turn first.
const ROUNDS = 8;

// Keeps one device's folder (through its vault) and the workspace's shared documents in step.
//
// Both ways go through what the two last agreed on, per document (`agreed`): where the folder
// differs from it, someone changed it here, and that difference is written into the shared
// documents; where the workspace then differs from it, the folder is brought to the workspace.
// Local changes go first, so one made while remote ones arrive is shared, never undone.
export class FolderPeer {
  private readonly vault: Vault;
  private readonly client: SyncClient;
  private readonly placement: Placement;
  private readonly workspace: Workspace;
  private readonly onError: (error: unknown) => void;
  private readonly agreed: Agreed;
  // Documents to compare with the folder (null: all) and with the workspace.
  private touched: Set<string> | null = null;
  private arrived = new Set<string>();
  // Documents the folder could not take as they are, with what was asked: not asked again until
  // that, or something in the folder, changes.
  private readonly refused = new Map<string, string>();
  // Trashed documents deleted for good on this device: the trash is each device's own.
  private readonly emptied = new Set<string>();
  private readonly folder: AttachedPeer;
  private state: State = { kind: "idle" };
  private readonly closers: (() => void)[];

  constructor(options: FolderPeerOptions) {
    this.vault = options.vault;
    this.client = options.client;
    this.placement = options.placement ?? treePlacement(options.client);
    this.workspace = new Workspace(this.client, this.placement);
    this.onError = options.onError ?? ((error) => console.error("[relay-folder]", error));
    this.agreed = new Map(options.agreed);
    this.folder = this.vault.bridge.attachPeer((ids) => {
      if (this.touched) for (const id of ids) this.touched.add(id);
      this.wake();
    });
    this.closers = [
      () => this.folder.detach(),
      this.client.subscribe((event) => {
        if (event.type !== "remote" && event.type !== "reload") return;
        for (const id of event.docs) {
          this.arrived.add(id);
          this.workspace.changed(id);
        }
        this.wake();
      }),
      this.placement.subscribe(() => {
        this.workspace.moved();
        this.wake();
      }),
    ];
    this.wake();
  }

  // Resolves once the folder and what this device holds of the workspace agree.
  async settle(): Promise<void> {
    while (this.state.kind === "running") await this.state.done;
  }

  get settled(): boolean {
    return this.state.kind !== "running";
  }

  async stop(): Promise<void> {
    const running = this.state.kind === "running" ? this.state.done : null;
    this.state = { kind: "stopped" };
    for (const close of this.closers.splice(0)) close();
    await running;
  }

  private wake(): void {
    if (this.state.kind === "stopped") return;
    if (this.state.kind === "running") {
      this.state.again = true;
      return;
    }
    const running: State = { kind: "running", again: true, done: Promise.resolve() };
    this.state = running;
    running.done = (async () => {
      await this.vault.indexed.catch(() => {});
      while (this.state === running && running.again) {
        running.again = false;
        try {
          await this.folder.run((folder) => this.turn(folder));
        } catch (error) {
          this.onError(error);
        }
      }
      if (this.state === running) this.state = { kind: "idle" };
    })();
  }

  private async turn(folder: PeerFolder): Promise<void> {
    let wanted: PeerDocument[] = [];
    for (let round = 0; round < ROUNDS; round++) {
      if (this.state.kind === "stopped") return;
      if (!(await this.capture(folder))) return this.wake();
      wanted = this.missing();
      if (!wanted.length) return;
      const result = await folder.apply(wanted);
      for (const d of wanted) {
        const landed = result.landed.get(d.id);
        const before = this.agreed.get(d.id);
        if (landed?.place) this.agreed.set(d.id, { ...d, title: landed.title });
        else if (landed?.text && before) this.agreed.set(d.id, { ...before, text: d.text });
        if (result.status === "applied" && (!landed?.place || landed.title !== d.title)) {
          this.refused.set(d.id, askedFor(d));
        }
      }
      if (result.status === "busy") return this.wake();
    }
    // What the folder has not taken after this many rounds it will not take now.
    for (const d of wanted) this.refused.set(d.id, askedFor(d));
    this.wake();
  }

  // Changes made on this device since the last agreement, into the shared documents. False while
  // an operation's files are still to be written: then the folder is between two states.
  private async capture(folder: PeerFolder): Promise<boolean> {
    const asked = this.touched;
    this.touched = new Set();
    if (asked?.size === 0) return true;
    // The index made sort keys of its own for what `materialise` wrote.
    if (asked === null) await folder.setOrder(this.agreed.values());
    let read;
    try {
      read = await folder.read(asked ?? undefined);
    } catch (error) {
      this.touched = asked && new Set([...asked, ...this.touched]);
      throw error;
    }
    if (read.busy.length > 0) {
      this.touched = asked && new Set([...asked, ...this.touched]);
      return false;
    }
    const stuck = new Set(read.stuck);
    const conflicts: { id: string; text: string; change: FileChange & { status: "conflict" } }[] =
      [];
    for (const id of asked ?? new Set([...read.documents.keys(), ...this.agreed.keys()])) {
      if (stuck.has(id)) {
        this.touched.add(id);
        continue;
      }
      const now = read.documents.get(id);
      const before = this.agreed.get(id);
      if (!now) {
        if (before) this.captureGone(before);
        continue;
      }
      if (before && same(before, now)) continue;
      this.refused.clear();
      this.emptied.delete(id);
      const change = this.captureDocument(before ?? null, now);
      if (change?.status === "conflict") conflicts.push({ id, text: now.text ?? "", change });
      const database = now.database === undefined ? before?.database : now.database;
      this.agreed.set(id, { ...now, database });
    }
    for (const { id, text, change } of conflicts) {
      if (text !== "") await folder.keepConflict(id, text, change.conflicts);
    }
    return conflicts.length > 0 ? this.capture(folder) : true;
  }

  // Deleted by another program: the others keep it in their trash, and so does this device.
  private captureGone(before: PeerDocument): void {
    this.refused.clear();
    this.agreed.delete(before.id);
    if (before.trashed) this.emptied.add(before.id);
    else this.place(before.id, { trashed: true });
  }

  private captureDocument(before: PeerDocument | null, now: PeerDocument): FileChange | null {
    const { id } = now;
    let change: FileChange | null = null;
    if (!before) this.place(id, { parent: now.parentId, order: now.sortKey, trashed: now.trashed });
    else {
      const place: Partial<Place> = {};
      if (before.trashed !== now.trashed) place.trashed = now.trashed;
      if (!now.trashed) {
        if (before.parentId !== now.parentId) place.parent = now.parentId;
        if (before.sortKey !== now.sortKey) place.order = now.sortKey;
      }
      if (Object.keys(place).length) this.place(id, place);
    }
    const known = this.workspace.has(id);
    this.client.change(id, (ydoc) => {
      if (!known) {
        fromFile(ydoc, now.title, now.text ?? "");
        if (now.text === null) setFolder(ydoc, "");
      } else {
        // Without an agreement the page as it is here is the base: this folder's text wins.
        const page = this.workspace.file(id);
        const from = before ?? { title: page.title, text: page.folder ? null : page.text };
        if (from.title !== now.title && !now.trashed) setTitle(ydoc, now.title);
        if (now.text !== null && from.text !== now.text) {
          change = applyFile(ydoc, from.text ?? (page.folder ? page.text : ""), now.text);
        }
        // Without an agreement a note that is not here was never here, not removed.
        if (now.text === null && before && before.text !== null) setFolder(ydoc, before.text);
        if (now.text !== null) setFolder(ydoc, null);
      }
      if (now.text !== null && !now.trashed) {
        const stamped = withId(now.text, id);
        if (stamped !== now.text) applyFile(ydoc, now.text, stamped);
      }
      if (now.database !== undefined) {
        const from = before ? (before.database ?? null) : null;
        if (stableJson(from) !== stableJson(now.database)) writeDatabase(ydoc, from, now.database);
      }
    });
    this.workspace.changed(id);
    this.arrived.add(id);
    return change;
  }

  private place(id: string, change: Partial<Place>): void {
    this.placement.set(id, change);
    this.workspace.moved();
  }

  // The documents of the workspace that the folder does not have as they are, parents first.
  private missing(): PeerDocument[] {
    if (this.workspace.stale) {
      for (const id of this.workspace.places().keys()) this.arrived.add(id);
    }
    const out: PeerDocument[] = [];
    for (const id of this.arrived) {
      const wanted = this.workspace.document(id);
      const here = this.agreed.get(id);
      if (!wanted || (here ? same(here, wanted) : wanted.trashed && this.emptied.has(id))) {
        this.arrived.delete(id);
        continue;
      }
      if (this.refused.get(id) === askedFor(wanted)) continue;
      out.push(wanted);
    }
    const depth = new Map(out.map((d) => [d.id, d.trashed ? 0 : this.workspace.depth(d.id)]));
    return out.sort((a, b) => depth.get(a.id)! - depth.get(b.id)! || (a.id < b.id ? -1 : 1));
  }
}

const askedFor = (d: PeerDocument) =>
  JSON.stringify([
    d.parentId,
    d.title,
    d.sortKey,
    d.trashed,
    d.text,
    stableJson(d.database ?? null),
  ]);

// Where a trashed document would go back to is not compared: it moves only when it is restored.
function same(a: PeerDocument, b: PeerDocument): boolean {
  if (a.trashed !== b.trashed || a.text !== b.text) return false;
  if (a.trashed) return true;
  return (
    a.title === b.title &&
    a.parentId === b.parentId &&
    a.sortKey === b.sortKey &&
    (a.database === b.database || stableJson(a.database ?? null) === stableJson(b.database ?? null))
  );
}
