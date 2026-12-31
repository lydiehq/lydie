import { withId } from "@lydie/bridge-fs/browser";
import type { AttachedPeer, PeerDocument, PeerFolder, Vault } from "@lydie/bridge-fs/browser";
import {
  applyFile,
  fromFile,
  kindOf,
  pageFileOf,
  setFolder,
  setTitle,
  stableJson,
  TREE,
  treePlacement,
  writeDatabase,
} from "@lydie/relay";
import type { ClientEvent, Place, Placement, Refusal, SyncClient } from "@lydie/relay";

import type { Agreed } from "./materialise.ts";
import { landedOf, Rows } from "./rows.ts";
import type { Row } from "./rows.ts";
import { Workspace } from "./workspace.ts";

export type FolderPeerOptions = {
  vault: Vault;
  client: SyncClient;
  // Where pages sit. Default: the workspace's tree document.
  placement?: Placement;
  // What `materialise` just wrote into the folder. Without it, what the client's storage has of an
  // earlier run counts, and with nothing there everything in the folder is new here.
  agreed?: Agreed;
  // A page that keeps changing is written after this long at the soonest, and a large one after longer
  // (`PATIENCE`). Default 250 ms.
  paceMs?: number;
  onError?: (error: unknown) => void;
};

type State =
  | { kind: "idle" }
  // Pages changed that are not written yet: `timer` is for the first that is due.
  | { kind: "waiting"; timer: ReturnType<typeof setTimeout> }
  // `again`: something changed since this run last looked.
  | { kind: "running"; again: boolean; done: Promise<void> }
  | { kind: "stopped" };

// Rounds of one turn on the bridge's queue: more means the folder and the workspace keep
// changing, and others get their turn first.
const ROUNDS = 8;

// A page's file is brought up to date again after this many times as long as that takes, so that typing
// in one costs a few percent of a processor, whatever its size. `MAX_PACE_MS` is the latest.
const PATIENCE = 60;
const MAX_PACE_MS = 5_000;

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
  private readonly rows: Rows;
  // The index gave what `materialise` wrote sort keys of its own.
  private isFresh: boolean;
  // Pages the relay is known to have.
  private readonly stored = new Set<string>();
  // Documents to compare with the folder (null: all) and with the workspace.
  private touched: Set<string> | null = null;
  private arrived = new Set<string>();
  // Of those, the ones whose text changed, and when each is due.
  private readonly due = new Map<string, number>();
  private readonly paceMs: number;
  // This peer is writing into the pages itself.
  private isWriting = false;
  // Documents the folder could not take as they are, with what was asked: not asked again until
  // that, or something in the folder, changes.
  private readonly refused = new Map<string, string>();
  // What the files of pages that cannot be read say: a change in one waits until its page can be.
  private readonly held = new Map<string, string | null>();
  // The last refused edit of each page, among those still to be kept.
  private readonly handed = new Map<string, string>();
  // Documents another program deleted, as they were: it may only have been moving them.
  private readonly removed = new Map<string, PeerDocument>();
  private readonly folder: AttachedPeer;
  private state: State = { kind: "idle" };
  private readonly closers: (() => void)[];

  constructor(options: FolderPeerOptions) {
    this.vault = options.vault;
    this.client = options.client;
    this.placement = options.placement ?? treePlacement(options.client);
    this.paceMs = options.paceMs ?? 250;
    this.onError = options.onError ?? ((error) => console.error("[relay-folder]", error));
    this.rows = new Rows(this.client, options.agreed);
    this.workspace = new Workspace(this.client, this.placement, (id) => this.rows.agreedOn(id));
    for (const id of this.client.ids()) if (this.client.level(id) !== null) this.stored.add(id);
    this.client.storesFirst = true;
    this.isFresh = options.agreed !== undefined;
    this.folder = this.vault.bridge.attachPeer(
      (ids) => {
        if (this.touched) for (const id of ids) this.touched.add(id);
        this.wake();
      },
      { mayEdit: (id) => this.mayEdit(id) },
    );
    this.closers = [
      () => this.folder.detach(),
      this.client.subscribe((event) => this.heard(event)),
      this.placement.subscribe(() => {
        if (this.isWriting) return;
        this.workspace.moved();
        this.retry("unplaced");
        this.wake();
      }),
    ];
    this.wake();
  }

  // Resolves once the folder and what this device holds of the workspace agree.
  async settle(): Promise<void> {
    while (this.state.kind === "running" || this.state.kind === "waiting") {
      // Not forgotten: a turn under way may have put one off.
      for (const id of this.due.keys()) this.due.set(id, 0);
      if (this.state.kind === "waiting") this.wake();
      else await this.state.done;
    }
  }

  get settled(): boolean {
    return this.state.kind === "idle" || this.state.kind === "stopped";
  }

  async stop(): Promise<void> {
    // What was typed a moment ago is in the pages; the next run writes it into the folder.
    const running = this.state.kind === "running" ? this.state.done : null;
    if (this.state.kind === "waiting") clearTimeout(this.state.timer);
    this.state = { kind: "stopped" };
    for (const close of this.closers.splice(0)) close();
    await running;
    this.rows.end();
    await this.client.save();
  }

  // A page's text changed. The first change after a while is due at once, or as soon as it may be.
  private typed(id: string): void {
    if (!this.due.has(id)) {
      const pace = Math.max(this.paceMs, this.workspace.cost(id) * PATIENCE);
      this.due.set(id, performance.now() + Math.min(pace, MAX_PACE_MS));
    }
    if (this.state.kind === "idle") this.wait();
  }

  // Until the first page is due. What else happens meanwhile does not wait for it.
  private wait(): void {
    const first = Math.min(...this.due.values());
    if (first === Infinity) return void (this.state = { kind: "idle" });
    const timer = setTimeout(() => this.wake(), Math.max(0, first - performance.now()));
    this.state = { kind: "waiting", timer };
  }

  private wake(): void {
    if (this.state.kind === "stopped") return;
    if (this.state.kind === "waiting") clearTimeout(this.state.timer);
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
      if (this.state === running) this.wait();
    })();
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
    if (event.type === "local" && this.isWriting) return;
    switch (event.type) {
      // An editor on this device writes into the page; the folder follows it as it follows the others.
      case "local":
      case "remote": {
        let isNew = false;
        for (const id of event.docs) {
          if (!isPage(id)) continue;
          this.arrived.add(id);
          this.workspace.changed(id);
          if (this.rows.agreedOn(id)) this.typed(id);
          else isNew = true;
        }
        if (!isNew) return;
        break;
      }
      case "reload":
        for (const id of event.docs) {
          if (!isPage(id)) continue;
          this.arrived.add(id);
          this.workspace.changed(id);
          // Held back while the page was on its way.
          this.touched?.add(id);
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

  // Changes the client no longer has.
  private handedBack(refusal: Refusal): void {
    const { doc: id, reason } = refusal;
    if (refusal.kind !== "document" || !isPage(id)) return;
    this.workspace.changed(id);
    if (!this.rows.has(id)) return;
    if (this.stored.has(id)) {
      const { text, folder } = pageFileOf(refusal.state);
      if (folder) return;
      const before = refusal.follows ? this.handed.get(id) : undefined;
      this.handed.set(id, this.rows.owe({ id, text, conflicts: [] }, before));
      return;
    }
    // A page made here that the relay never had: its file is all there is of it. One that was only
    // refused along with something else is offered again.
    if (reason === "atomic" || reason === "fenced") {
      this.rows.set(id, null);
      this.touched?.add(id);
    } else {
      this.rows.set(id, { kind: "local", why: "refused" });
    }
  }

  private gone(id: string): void {
    this.stored.delete(id);
    this.workspace.changed(id);
    const document = this.rows.agreedOn(id);
    if (!document) {
      this.touched?.add(id);
      return;
    }
    this.rows.set(id, { kind: "taken", document, left: document.trashed });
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
      // Started again without a change that is in its folder, this device would take it for its own.
      for (const d of wanted) if (!leaving.has(d.id)) this.rows.coming(d);
      await this.client.save();
      const started = performance.now();
      const result = await folder.apply(
        wanted.map((d) => (this.held.has(d.id) ? { ...d, text: this.held.get(d.id)! } : d)),
      );
      if (wanted.length === 1) {
        this.workspace.wrote(wanted[0]!.id, performance.now() - started);
      }
      for (const d of wanted) {
        const landed = result.landed.get(d.id);
        const title = landed?.title ?? d.title;
        if (landed?.place) this.landed({ ...d, title }, leaving.has(d.id));
        else if (landed?.text) this.landedText(d);
        else this.rows.settle(d.id);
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
      this.rows.set(document.id, { kind: "taken", document, left: isLeaving || document.trashed });
    } else if (row?.kind !== "local") {
      this.rows.set(document.id, { kind: "shared", document });
    } else this.rows.settle(document.id);
  }

  private landedText({ id, text }: PeerDocument): void {
    const row = this.rows.get(id);
    if (row?.kind !== "shared" && row?.kind !== "taken") return this.rows.settle(id);
    this.rows.set(id, { ...row, document: { ...row.document, text } });
  }

  // Pages that are here again after they were taken from this device, or that others have too.
  private welcome(): void {
    for (const id of this.arrived) {
      const row = this.rows.get(id);
      if (!row || !this.client.has(id)) continue;
      if (row.kind === "taken") {
        const document = { ...row.document, trashed: row.left };
        this.rows.set(id, { kind: "shared", document });
      } else if (row.kind === "local") this.rows.set(id, null);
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
        await folder.setOrder([...this.rows.ids()].flatMap((id) => this.rows.agreedOn(id) ?? []));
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
    for (const [id, row] of this.rows.interrupted) {
      const now = documents.get(id);
      if (now) this.rows.set(id, { kind: "shared", document: landedOf(row, now) });
      else this.rows.settle(id);
    }
    this.rows.interrupted.clear();
    const changed: PeerDocument[] = [];
    for (const id of asked ?? new Set([...documents.keys(), ...this.rows.ids()])) {
      const now = documents.get(id);
      const row = this.rows.get(id);
      // A page the relay has is never made anew from its file: the two would add up.
      const isAwaited =
        this.client.awaits(id) ||
        this.client.isUnreadable(id) ||
        (row?.kind === "shared" && !this.client.has(id) && this.client.seen === 0);
      this.held.delete(id);
      if (this.client.isUnreadable(id) && now && row) this.held.set(id, now.text);
      if (stuck.has(id) || isAwaited) this.touched.add(id);
      else if (row?.kind === "taken") this.captureTaken(row, now);
      else if (row?.kind === "local") {
        if (!now) this.rows.set(id, null);
        else if (row.why === "unplaced" || (row.why === "refused" && asked)) changed.push(now);
      } else if (!now) this.captureGone(id, row, asked !== null || this.rows.isComplete);
      else {
        if (row?.kind === "shared" && !this.client.has(id)) this.rows.set(id, null);
        const before = this.rows.agreedOn(id);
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
      const before = this.rows.agreedOn(d.id);
      if (!before || d.trashed || d.parentId === null || before.parentId === d.parentId) continue;
      const others = movedInto.get(d.parentId);
      if (others) others.push(d);
      else movedInto.set(d.parentId, [d]);
    }
    let created = false;
    for (const now of changed) {
      const { id } = now;
      if (this.client.has(id)) {
        this.write(() => this.captureDocument(this.rows.agreedOn(id), now));
      } else if (this.mayPlace(id) && (now.trashed || this.isShared(now.parentId))) {
        // A page is nowhere without its place, and what moved into it has no other.
        const others = movedInto.get(id) ?? [];
        this.write(() =>
          this.client.atomic(() => {
            this.captureNew(now);
            for (const d of others) this.capturePlace(this.rows.agreedOn(d.id), d);
          }),
        );
        created = true;
      } else {
        this.rows.set(id, { kind: "local", why: "unplaced" });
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
    this.rows.set(id, { kind: "shared", document });
    this.removed.delete(id);
    this.workspace.changed(id);
    this.arrived.add(id);
  }

  // Deleted by another program: the others keep it in their trash, and so does this device. One
  // it may not delete is written again.
  private captureGone(id: string, row: Row | undefined, isCertain: boolean): void {
    if (row?.kind !== "shared") return;
    this.refused.clear();
    this.arrived.add(id);
    if (row.document.trashed) {
      // One restored and then deleted, by a run that was killed before storing it, is trashed again.
      this.rows.set(id, isCertain ? { kind: "emptied" } : null);
      return;
    }
    this.rows.set(id, null);
    if (!this.client.has(id) || !this.mayPlace(id)) return;
    this.removed.set(id, row.document);
    this.place(id, { trashed: true });
  }

  // Edits the page never got are kept beside its file, which then leaves the folder. After that
  // what happens to the file is this device's own.
  private captureTaken(row: Row & { kind: "taken" }, now: PeerDocument | undefined): void {
    if (!now) return this.rows.set(row.document.id, null);
    if (row.left) return;
    const { id, text } = now;
    if (text !== null && text !== row.document.text) this.rows.owe({ id, text, conflicts: [] });
    this.rows.set(id, { kind: "taken", document: now, left: now.trashed });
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
      if (isEdited) this.rows.owe({ id, text, conflicts: [] });
    } else {
      this.client.change(id, (ydoc) => {
        if (base.title !== now.title && !now.trashed) setTitle(ydoc, now.title);
        if (isEdited) {
          const from = base.text ?? (page.folder ? page.text : "");
          const change = applyFile(ydoc, from, text);
          if (change.status === "conflict") {
            this.rows.owe({ id, text, conflicts: change.conflicts });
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
    for (const [key, { id, text, conflicts }] of [...this.rows.owed]) {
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
            this.rows.set(copy, { kind: "local", why: "copy" });
          }
          made ||= copy !== null;
        } catch (error) {
          this.onError(error);
          continue;
        }
      }
      this.rows.paid(key);
    }
    return made;
  }

  // Changes pages and places, without taking that for someone else's doing.
  private write(run: () => void): void {
    const before = this.isWriting;
    this.isWriting = true;
    try {
      run();
    } finally {
      this.isWriting = before;
    }
  }

  private place(id: string, change: Partial<Place>): void {
    this.write(() => this.placement.set(id, change));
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
    const now = performance.now();
    const isLater = (id: string) => (this.due.get(id) ?? 0) > now;
    const refresh = () => {
      for (const id of this.arrived) {
        if (isLater(id)) continue;
        this.due.delete(id);
        if (!this.client.awaits(id)) this.workspace.refresh(id);
      }
    };
    refresh();
    if (this.workspace.stale) {
      // Only text may wait. A page put somewhere before the one it goes under would be refused.
      this.due.clear();
      refresh();
      for (const id of this.workspace.places().keys()) this.arrived.add(id);
    }
    const unkept = new Set([...this.rows.owed.values()].map((o) => o.id));
    const out: PeerDocument[] = [];
    for (const id of this.arrived) {
      if (this.client.awaits(id) || isLater(id)) continue;
      const wanted = this.workspace.document(id);
      const row = this.rows.get(id);
      const here = this.rows.agreedOn(id);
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
