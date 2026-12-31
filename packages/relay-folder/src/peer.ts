import { withId } from "@lydie/bridge-fs/browser";
import type { AttachedPeer, PeerDocument, PeerFolder, Vault } from "@lydie/bridge-fs/browser";
import {
  applyFile,
  fromFile,
  kindOf,
  pageFile,
  setFolder,
  setTitle,
  stableJson,
  TREE,
  treePlacement,
  writeDatabase,
} from "@lydie/relay";
import type { ClientEvent, Place, Placement, Refusal, SyncClient } from "@lydie/relay";

import type { Agreed } from "./materialise.ts";
import type { Owed, PeerChange, PeerStorage, Row } from "./storage.ts";
import { Workspace } from "./workspace.ts";

export type FolderPeerOptions = {
  vault: Vault;
  client: SyncClient;
  // Where pages sit. Default: the workspace's tree document.
  placement?: Placement;
  // What `materialise` just wrote into the folder. Without it, and with nothing stored, everything
  // in the folder is new here.
  agreed?: Agreed;
  // Where what the folder and the workspace agreed on is kept between runs. Without it a restarted
  // device counts as a new one.
  storage?: PeerStorage;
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
// Both ways go through what the two last agreed on, per document (`rows`): where the folder
// differs from it, someone changed it here, and that difference is written into the shared
// documents; where the workspace then differs from it, the folder is brought to the workspace.
// Local changes go first, so one made while remote ones arrive is shared, never undone, unless
// this device may not make it.
export class FolderPeer {
  private readonly vault: Vault;
  private readonly client: SyncClient;
  private readonly placement: Placement;
  private readonly workspace: Workspace;
  private readonly onError: (error: unknown) => void;
  private readonly storage: PeerStorage | null;
  private rows = new Map<string, Row>();
  private owed = new Map<string, Owed>();
  // Changed since they were last stored.
  private dirtyRows = new Set<string>();
  private dirtyOwed = new Set<string>();
  private saving: Promise<void> = Promise.resolve();
  // What the client said before `rows` was loaded; null afterwards.
  private early: ClientEvent[] | null = [];
  // The index gave what `materialise` wrote sort keys of its own.
  private isFresh: boolean;
  // Pages the relay is known to have.
  private readonly stored = new Set<string>();
  // Documents to compare with the folder (null: all) and with the workspace.
  private touched: Set<string> | null = null;
  private arrived = new Set<string>();
  // Documents the folder could not take as they are, with what was asked: not asked again until
  // that, or something in the folder, changes.
  private readonly refused = new Map<string, string>();
  // Documents another program deleted, as they were: it may only have been moving them.
  private readonly removed = new Map<string, PeerDocument>();
  private readonly folder: AttachedPeer;
  private state: State = { kind: "idle" };
  private readonly closers: (() => void)[];

  constructor(options: FolderPeerOptions) {
    this.vault = options.vault;
    this.client = options.client;
    this.placement = options.placement ?? treePlacement(options.client);
    this.workspace = new Workspace(this.client, this.placement);
    this.onError = options.onError ?? ((error) => console.error("[relay-folder]", error));
    this.storage = options.storage ?? null;
    this.isFresh = options.agreed !== undefined;
    for (const [id, document] of options.agreed ?? [])
      this.setRow(id, { kind: "shared", document });
    this.folder = this.vault.bridge.attachPeer(
      (ids) => {
        if (this.touched) for (const id of ids) this.touched.add(id);
        this.wake();
      },
      { mayEdit: (id) => this.mayEdit(id) },
    );
    this.closers = [
      () => this.folder.detach(),
      this.client.subscribe((event) => {
        if (this.early) this.early.push(event);
        else this.heard(event);
      }),
      this.placement.subscribe(() => {
        this.workspace.moved();
        this.retry("unplaced");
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
    await this.save();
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
          await this.load();
          await this.folder.run((folder) => this.turn(folder));
          await this.save();
        } catch (error) {
          this.onError(error);
        }
      }
      if (this.state === running) this.state = { kind: "idle" };
    })();
  }

  private async load(): Promise<void> {
    if (!this.early) return;
    const stored = this.isFresh ? null : await this.storage?.load();
    if (stored) {
      this.rows = stored.rows;
      this.owed = stored.owed;
    }
    for (const id of this.client.ids()) if (this.client.level(id) !== null) this.stored.add(id);
    const early = this.early;
    this.early = null;
    for (const event of early) this.heard(event);
  }

  // What the client holds is stored first: an agreement on a change that is then lost would undo
  // the change in the folder.
  private save(): Promise<void> {
    const rows = [...this.dirtyRows];
    const owed = [...this.dirtyOwed];
    this.dirtyRows.clear();
    this.dirtyOwed.clear();
    return this.store(rows, owed, () => this.client.save());
  }

  private store(rows: string[], owed: string[], first?: () => Promise<void>): Promise<void> {
    const { storage } = this;
    if (!storage || (!rows.length && !owed.length)) return this.saving;
    const change: PeerChange = {
      rows: new Map(rows.map((id) => [id, this.rows.get(id) ?? null])),
      owed: new Map(owed.map((key) => [key, this.owed.get(key) ?? null])),
    };
    const saved = this.saving.then(async () => {
      try {
        await first?.();
        await storage.save(change);
      } catch (error) {
        for (const id of rows) this.dirtyRows.add(id);
        for (const key of owed) this.dirtyOwed.add(key);
        throw error;
      }
    });
    this.saving = saved.catch(() => {});
    return saved;
  }

  private setRow(id: string, row: Row | null): void {
    if (row) this.rows.set(id, row);
    else this.rows.delete(id);
    this.dirtyRows.add(id);
  }

  private agreedOn(id: string): PeerDocument | null {
    const row = this.rows.get(id);
    return row?.kind === "shared" ? row.document : null;
  }

  private owe(owed: Owed): string {
    const key = crypto.randomUUID();
    this.owed.set(key, owed);
    this.dirtyOwed.add(key);
    return key;
  }

  private mayEdit(id: string): boolean {
    return this.rows.get(id)?.kind !== "taken" && this.client.mayWrite(id);
  }

  private mayPlace(id: string): boolean {
    return this.mayEdit(id) && (this.placement.mayPlace?.(id) ?? true);
  }

  // Pages only this device has are looked at again.
  private retry(why: "refused" | "unplaced", among?: ReadonlySet<string>): void {
    if (!this.touched) return;
    for (const [id, row] of this.rows) {
      if (row.kind === "local" && row.why === why && (!among || among.has(id))) {
        this.touched.add(id);
      }
    }
  }

  private heard(event: ClientEvent): void {
    switch (event.type) {
      case "remote":
      case "reload":
        for (const id of event.docs) {
          if (!isPage(id)) continue;
          this.arrived.add(id);
          this.workspace.changed(id);
          // Held back while the page was on its way.
          if (event.type === "reload") this.touched?.add(id);
        }
        break;
      case "refused":
        for (const refusal of event.refusals) this.handedBack(refusal);
        break;
      case "gone":
        for (const id of event.docs) if (isPage(id)) this.gone(id);
        break;
      case "level":
        for (const page of event.pages) this.stored.add(page);
        this.retry("refused", event.pages);
        this.retry("unplaced", event.pages);
        break;
      case "state":
        if (event.state !== "online") return;
        break;
      default:
        return;
    }
    this.wake();
  }

  // The client no longer has these changes, so what is to become of them is stored at once.
  private handedBack(refusal: Refusal): void {
    const { doc: id, reason } = refusal;
    if (refusal.kind !== "document" || !isPage(id)) return;
    this.workspace.changed(id);
    if (!this.rows.has(id)) return;
    if (this.stored.has(id)) {
      const { text, folder } = pageFile(
        { bytes: () => refusal.state, note: () => null, doc: (page) => this.client.doc(page) },
        id,
      );
      if (folder) return;
      this.report(this.store([], [this.owe({ id, text, conflicts: [] })]));
      return;
    }
    // A page made here that the relay never had: its file is all there is of it. One that was only
    // refused along with something else is offered again.
    if (reason === "atomic" || reason === "fenced") {
      this.setRow(id, null);
      this.touched?.add(id);
    } else {
      this.setRow(id, { kind: "local", why: "refused" });
    }
    this.report(this.store([id], []));
  }

  private gone(id: string): void {
    this.stored.delete(id);
    this.workspace.changed(id);
    const document = this.agreedOn(id);
    if (!document) {
      this.touched?.add(id);
      return;
    }
    this.setRow(id, { kind: "taken", document, left: document.trashed });
    this.report(this.store([id], []));
  }

  private report(done: Promise<void>): void {
    done.catch((error: unknown) => this.onError(error));
  }

  private async turn(folder: PeerFolder): Promise<void> {
    let wanted: PeerDocument[] = [];
    for (let round = 0; round < ROUNDS; round++) {
      if (this.state.kind === "stopped" || !(this.placement.ready?.() ?? true)) return;
      if (!(await this.capture(folder))) return this.wake();
      if ((await this.keepOwed(folder)) && !(await this.capture(folder))) return this.wake();
      const leaving = this.leaving();
      wanted = [...this.missing(), ...leaving.values()];
      if (!wanted.length) return;
      const result = await folder.apply(wanted);
      for (const d of wanted) {
        const landed = result.landed.get(d.id);
        const title = landed?.title ?? d.title;
        if (landed?.place) this.landed({ ...d, title }, leaving.has(d.id));
        else if (landed?.text) this.landedText(d);
        if (result.status === "applied" && (!landed?.place || title !== d.title)) {
          this.refused.set(d.id, askedFor(d));
        }
      }
      if (result.status === "busy") return this.wake();
    }
    // What the folder has not taken after this many rounds it will not take now.
    for (const d of wanted) this.refused.set(d.id, askedFor(d));
    this.wake();
  }

  // The page may have been taken from this device, or refused, while the folder was written.
  private landed(document: PeerDocument, isLeaving: boolean): void {
    const row = this.rows.get(document.id);
    if (row?.kind === "taken") {
      this.setRow(document.id, { kind: "taken", document, left: isLeaving || document.trashed });
    } else if (row?.kind !== "local") {
      this.setRow(document.id, { kind: "shared", document });
    }
  }

  private landedText({ id, text }: PeerDocument): void {
    const row = this.rows.get(id);
    if (row?.kind !== "shared" && row?.kind !== "taken") return;
    this.setRow(id, { ...row, document: { ...row.document, text } });
  }

  // Pages that are here again after they were taken from this device, or that others have too.
  private welcome(): void {
    for (const id of this.arrived) {
      const row = this.rows.get(id);
      if (!row || !this.client.has(id)) continue;
      if (row.kind === "taken") {
        const document = { ...row.document, trashed: row.left };
        this.setRow(id, { kind: "shared", document });
      } else if (row.kind === "local") this.setRow(id, null);
      else continue;
      this.touched?.add(id);
    }
  }

  // Changes made on this device since the last agreement, into the shared documents. False while
  // an operation's files are still to be written: then the folder is between two states.
  private async capture(folder: PeerFolder): Promise<boolean> {
    this.welcome();
    const asked = this.touched;
    this.touched = new Set();
    if (asked?.size === 0) return true;
    let read;
    try {
      if (this.isFresh) {
        await folder.setOrder([...this.rows.keys()].flatMap((id) => this.agreedOn(id) ?? []));
      }
      read = await folder.read(asked ?? undefined);
    } catch (error) {
      this.touched = asked && new Set([...asked, ...this.touched]);
      throw error;
    }
    if (read.busy.length > 0) {
      this.touched = asked && new Set([...asked, ...this.touched]);
      return false;
    }
    this.isFresh = false;
    const { documents } = read;
    const stuck = new Set(read.stuck);
    const changed: PeerDocument[] = [];
    for (const id of asked ?? new Set([...documents.keys(), ...this.rows.keys()])) {
      const now = documents.get(id);
      const row = this.rows.get(id);
      // A page the relay has is never made anew from its file: the two would add up.
      const isAwaited =
        this.client.awaits(id) ||
        (row?.kind === "shared" && !this.client.has(id) && this.client.seen === 0);
      if (stuck.has(id) || isAwaited) this.touched.add(id);
      else if (row?.kind === "taken") this.captureTaken(row, now);
      else if (row?.kind === "local") {
        if (!now) this.setRow(id, null);
        else if (row.why === "unplaced" || (row.why === "refused" && asked)) changed.push(now);
      } else if (!now) this.captureGone(id, row);
      else {
        if (row?.kind === "shared" && !this.client.has(id)) this.setRow(id, null);
        const before = this.agreedOn(id);
        if (!before || !same(before, now)) changed.push(now);
      }
    }
    if (!changed.length) return true;

    this.refused.clear();
    const depth = (d: PeerDocument) => {
      let steps = 0;
      for (let at = d; at.parentId !== null && steps < documents.size; steps++) {
        const parent = documents.get(at.parentId);
        if (!parent) break;
        at = parent;
      }
      return steps;
    };
    const depths = new Map(changed.map((d) => [d.id, depth(d)]));
    changed.sort((a, b) => depths.get(a.id)! - depths.get(b.id)!);
    const movedInto = new Map<string, PeerDocument[]>();
    for (const d of changed) {
      const before = this.agreedOn(d.id);
      if (!before || d.trashed || d.parentId === null || before.parentId === d.parentId) continue;
      const others = movedInto.get(d.parentId);
      if (others) others.push(d);
      else movedInto.set(d.parentId, [d]);
    }
    let created = false;
    for (const now of changed) {
      const { id } = now;
      if (this.client.has(id)) {
        this.captureDocument(this.agreedOn(id), now);
      } else if (this.mayPlace(id) && (now.trashed || this.isShared(now.parentId))) {
        // A page is nowhere without its place, and what moved into it has no other.
        this.client.atomic(() => {
          this.captureNew(now);
          for (const d of movedInto.get(id) ?? []) this.capturePlace(this.agreedOn(d.id), d);
        });
        created = true;
      } else {
        this.setRow(id, { kind: "local", why: "unplaced" });
      }
    }
    // What was under one of them may have a place now.
    if (created) this.retry("unplaced");
    return true;
  }

  // Whether what is under this document can have a place in the workspace.
  private isShared(parentId: string | null): boolean {
    const row = parentId === null ? undefined : this.rows.get(parentId);
    return row?.kind !== "local" && row?.kind !== "taken";
  }

  private captureNew(now: PeerDocument): void {
    const { id, title, text } = now;
    this.place(id, { parent: now.parentId, order: now.sortKey, trashed: now.trashed });
    this.client.change(id, (ydoc) => {
      fromFile(ydoc, title, text ?? "");
      if (text === null) setFolder(ydoc, "");
      else if (!now.trashed) applyFile(ydoc, text, withId(text, id));
      if (now.database) writeDatabase(ydoc, null, now.database);
    });
    this.agree(null, now);
  }

  private agree(before: PeerDocument | null, now: PeerDocument): void {
    const { id } = now;
    const database = now.database === undefined ? before?.database : now.database;
    const document: PeerDocument = { ...now };
    if (database !== undefined) document.database = database;
    this.setRow(id, { kind: "shared", document });
    this.removed.delete(id);
    this.workspace.changed(id);
    this.arrived.add(id);
  }

  // Deleted by another program: the others keep it in their trash, and so does this device. One
  // it may not delete is written again.
  private captureGone(id: string, row: Row | undefined): void {
    if (row?.kind !== "shared") return;
    this.refused.clear();
    this.arrived.add(id);
    if (row.document.trashed) {
      this.setRow(id, { kind: "emptied" });
      return;
    }
    this.setRow(id, null);
    if (!this.client.has(id) || !this.mayPlace(id)) return;
    this.removed.set(id, row.document);
    this.place(id, { trashed: true });
  }

  // Edits the page never got are kept beside its file, which then leaves the folder. After that
  // what happens to the file is this device's own.
  private captureTaken(row: Row & { kind: "taken" }, now: PeerDocument | undefined): void {
    if (!now) return this.setRow(row.document.id, null);
    if (row.left) return;
    const { id, text } = now;
    if (text !== null && text !== row.document.text) this.owe({ id, text, conflicts: [] });
    this.setRow(id, { kind: "taken", document: now, left: now.trashed });
  }

  private capturePlace(before: PeerDocument | null, now: PeerDocument): void {
    const { id, parentId, sortKey, trashed } = now;
    if (!this.mayPlace(id)) return;
    const parent = this.isShared(parentId) ? { parent: parentId } : {};
    if (!before) {
      const isPlaced = this.workspace.places().has(id) && !this.removed.has(id);
      if (!isPlaced) this.place(id, { ...parent, order: sortKey, trashed });
      return;
    }
    const place: Partial<Place> = {};
    if (before.trashed !== trashed) place.trashed = trashed;
    if (!trashed) {
      if (before.parentId !== parentId) Object.assign(place, parent);
      if (before.sortKey !== sortKey) place.order = sortKey;
    }
    if (Object.keys(place).length) this.place(id, place);
  }

  // A change to a page the workspace has. Without an agreement (`before`) nobody can say who
  // changed what, so the page stays as it is and a file that says otherwise is kept beside it.
  private captureDocument(before: PeerDocument | null, now: PeerDocument): void {
    const { id, text } = now;
    this.capturePlace(before, now);
    const page = this.workspace.file(id);
    const base = before ?? this.removed.get(id) ?? null;
    const isEdited =
      text !== null && text !== base?.text && text !== page.text && withId(text, id) !== page.text;
    if (!base || !this.mayEdit(id)) {
      if (isEdited) this.owe({ id, text, conflicts: [] });
    } else {
      this.client.change(id, (ydoc) => {
        if (base.title !== now.title && !now.trashed) setTitle(ydoc, now.title);
        if (isEdited) {
          const from = base.text ?? (page.folder ? page.text : "");
          const change = applyFile(ydoc, from, text);
          if (change.status === "conflict") {
            this.owe({ id, text, conflicts: change.conflicts });
          }
        }
        // A note that was never agreed on was never here, not removed.
        if (text === null && before && before.text !== null) setFolder(ydoc, before.text);
        if (text !== null) {
          setFolder(ydoc, null);
          if (!now.trashed) applyFile(ydoc, text, withId(text, id));
        }
        if (now.database !== undefined) {
          const from = base.database ?? null;
          if (stableJson(from) !== stableJson(now.database)) {
            writeDatabase(ydoc, from, now.database);
          }
        }
      });
    }
    this.agree(before, now);
  }

  // Makes the conflict copies that are due, and answers whether there were any. The copy of an edit
  // to a page this device may not write is for whoever made it, so it stays here.
  private async keepOwed(folder: PeerFolder): Promise<boolean> {
    let made = false;
    for (const [key, { id, text, conflicts }] of [...this.owed]) {
      const row = this.rows.get(id);
      const isLeaving = row?.kind === "taken" && !row.left;
      if (this.client.awaits(id) || isLeaving) continue;
      const isShared = this.client.has(id);
      if (text !== "" && !(isShared && this.workspace.file(id).text === text)) {
        try {
          const copy = await folder.keepConflict(id, text, conflicts);
          // Its own file is still to be written.
          if (copy === null && isShared && row?.kind !== "emptied") continue;
          if (copy !== null && !this.mayEdit(id)) {
            this.setRow(copy, { kind: "local", why: "copy" });
          }
          made ||= copy !== null;
        } catch (error) {
          this.onError(error);
          continue;
        }
      }
      this.owed.delete(key);
      this.dirtyOwed.add(key);
    }
    return made;
  }

  private place(id: string, change: Partial<Place>): void {
    this.placement.set(id, change);
    this.workspace.moved();
  }

  // Pages taken from this device whose files are still in the folder, once the pages it keeps are
  // out from under them: the trash takes a folder with all that is in it.
  private leaving(): Map<string, PeerDocument> {
    const out = new Map<string, PeerDocument>();
    for (const [id, row] of this.rows) {
      if (row.kind === "taken" && !row.left) out.set(id, { ...row.document, trashed: true });
    }
    if (!out.size) return out;
    for (const [, row] of this.rows) {
      if (row.kind !== "shared" || row.document.trashed) continue;
      const seen = new Set<string>();
      for (let at = row.document.parentId; at !== null && !seen.has(at);) {
        seen.add(at);
        out.delete(at);
        const parent = this.rows.get(at);
        at =
          parent?.kind === "shared" || parent?.kind === "taken" ? parent.document.parentId : null;
      }
    }
    for (const [id, d] of out) if (this.refused.get(id) === askedFor(d)) out.delete(id);
    return out;
  }

  // The documents of the workspace that the folder does not have as they are, parents first.
  private missing(): PeerDocument[] {
    if (this.workspace.stale) {
      for (const id of this.workspace.places().keys()) this.arrived.add(id);
    }
    const unkept = new Set([...this.owed.values()].map((o) => o.id));
    const out: PeerDocument[] = [];
    for (const id of this.arrived) {
      if (this.client.awaits(id)) continue;
      const wanted = this.workspace.document(id);
      const row = this.rows.get(id);
      const here = this.agreedOn(id);
      if (!wanted || (here ? same(here, wanted) : wanted.trashed && row?.kind === "emptied")) {
        this.arrived.delete(id);
        continue;
      }
      // Its file holds an edit that is nowhere else yet.
      if (here && unkept.has(id)) continue;
      if (this.refused.get(id) === askedFor(wanted)) continue;
      out.push(wanted);
    }
    const depth = new Map(out.map((d) => [d.id, d.trashed ? 0 : this.workspace.depth(d.id)]));
    return out.sort((a, b) => depth.get(a.id)! - depth.get(b.id)! || (a.id < b.id ? -1 : 1));
  }
}

const isPage = (id: string) => id !== TREE && kindOf(id)?.log === false;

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
