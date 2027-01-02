import { withId } from "@lydie/bridge-fs/browser";
import type { AttachedPeer, PeerDocument, PeerFolder, Vault } from "@lydie/bridge-fs/browser";

import type { PageEdit, Pages, PagesEvent, Place } from "./pages.ts";
import { landedOf, Rows } from "./rows.ts";
import type { Row } from "./rows.ts";
import { baseOf, bodyOf, changedProperties, stableJson, withoutId } from "./text.ts";
import { Workspace } from "./workspace.ts";

export type FolderPeerOptions = {
  vault: Vault;
  pages: Pages;
  // More files than this gone at once are not deleted in the workspace before someone says so. Default 25.
  deletesAtOnce?: number;
  // Asked when that happens. The answer is `answerDeletes`.
  onManyDeleted?: (ids: readonly string[]) => void;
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

// How many earlier texts of a page's file are remembered.
const EARLIER = 8;

// Keeps one device's folder (through its vault) and the pages of a workspace in step.
//
// Both ways go through what the two last agreed on, per document (`rows`): where the folder
// differs from it, someone changed it here, and that difference is written into the workspace; where
// the workspace then differs from it, the folder is brought to the workspace. Local changes go first,
// so one made while remote ones arrive is shared, never undone, unless this person may not make it.
export class FolderPeer {
  private readonly vault: Vault;
  private readonly pages: Pages;
  private readonly workspace: Workspace;
  private readonly rows: Rows;
  private readonly onError: (error: unknown) => void;
  // Documents to compare with the folder (null: all) and with the workspace.
  private touched: Set<string> | null = null;
  private arrived = new Set<string>();
  // Documents the folder could not take as they are, with what was asked: not asked again until
  // that, or something in the folder, changes.
  private readonly refused = new Map<string, string>();
  // Documents another program deleted, as they were: it may only have been moving them.
  private readonly removed = new Map<string, PeerDocument>();
  // What files said before the last changes from elsewhere, oldest first.
  private readonly earlier = new Map<string, string[]>();
  // Gone from the folder, and not from the workspace before someone says so.
  private readonly asking = new Set<string>();
  private readonly folder: AttachedPeer;
  private state: State = { kind: "idle" };
  private readonly closers: (() => void)[];

  constructor(private readonly options: FolderPeerOptions) {
    this.vault = options.vault;
    this.pages = options.pages;
    this.onError = options.onError ?? ((error) => console.error("[live-folder]", error));
    this.rows = new Rows(this.pages);
    this.workspace = new Workspace(this.pages, (id) => this.rows.agreedOn(id));
    this.folder = this.vault.bridge.attachPeer(
      (ids) => {
        if (this.touched) for (const id of ids) this.touched.add(id);
        this.wake();
      },
      { mayEdit: (id) => this.mayEdit(id) },
    );
    for (const id of this.pages.ids()) this.arrived.add(id);
    this.closers = [() => this.folder.detach(), this.pages.subscribe((event) => this.heard(event))];
    this.wake();
  }

  // Resolves once the folder and what this device has of the workspace agree.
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
    this.rows.end();
    await this.pages.save();
  }

  // Whether the files that were gone all at once are to be deleted in the workspace too, or written again.
  answerDeletes(answer: "delete" | "restore"): void {
    const ids = [...this.asking];
    this.asking.clear();
    for (const id of ids) {
      if (answer === "delete") this.captureGone(id, this.rows.get(id), true);
      else this.rows.set(id, null);
      this.arrived.add(id);
    }
    this.refused.clear();
    this.wake();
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

  private mayEdit(id: string): boolean {
    return this.rows.get(id)?.kind !== "taken" && this.pages.mayWrite(id);
  }

  private mayPlace(id: string): boolean {
    return this.rows.get(id)?.kind !== "taken" && this.pages.mayPlace(id);
  }

  // Whether the page is someone else's to change: a copy of an edit to it is for whoever made it.
  private isReadOnly(id: string): boolean {
    const level = this.pages.level(id);
    return this.rows.get(id)?.kind === "taken" || level === "view" || level === "comment";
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

  private heard(event: PagesEvent): void {
    switch (event.type) {
      case "changed":
        for (const id of event.ids) {
          this.arrived.add(id);
          this.workspace.changed(id);
          // Held back while its text was on the way.
          this.touched?.add(id);
        }
        break;
      case "refused":
        this.handedBack(event);
        break;
      case "gone":
        for (const id of event.ids) this.gone(id);
        break;
      case "level":
        for (const id of event.ids) this.touched?.add(id);
        this.retry("unplaced");
        break;
    }
    this.wake();
  }

  private handedBack({ id, isNew, text }: PagesEvent & { type: "refused" }): void {
    // Its file is all there is of a page the workspace did not take.
    if (!isNew) this.rows.owe({ id, text: text ?? "", conflicts: [] });
    else if (this.rows.has(id)) this.rows.set(id, { kind: "local", why: "refused" });
  }

  private gone(id: string): void {
    this.workspace.changed(id);
    const document = this.rows.agreedOn(id);
    if (!document) {
      this.touched?.add(id);
      return;
    }
    this.asking.delete(id);
    this.rows.set(id, { kind: "taken", document, left: document.trashed });
  }

  private async turn(folder: PeerFolder): Promise<void> {
    try {
      await this.rounds(folder);
    } finally {
      await this.pages.save();
    }
  }

  private async rounds(folder: PeerFolder): Promise<void> {
    let wanted: PeerDocument[] = [];
    for (let round = 0; round < ROUNDS; round++) {
      if (this.state.kind === "stopped" || !this.pages.isReady()) return;
      if (!(await this.capture(folder))) return this.wake();
      if ((await this.keepOwed(folder)) && !(await this.capture(folder))) return this.wake();
      // What came of the changes is what the folder is to hold.
      await this.pages.save();
      const leaving = this.leaving();
      wanted = [...this.missing(), ...leaving.values()];
      if (!wanted.length) return;
      // Started again without a change that is in its folder, this device would take it for its own.
      for (const d of wanted) if (!leaving.has(d.id)) this.rows.coming(d);
      await this.pages.save();
      const result = await folder.apply(wanted);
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
    this.replaced(document);
    const row = this.rows.get(document.id);
    if (row?.kind === "taken") {
      this.rows.set(document.id, { kind: "taken", document, left: isLeaving || document.trashed });
    } else if (row?.kind !== "local") {
      this.rows.set(document.id, { kind: "shared", document });
    } else this.rows.settle(document.id);
  }

  private replaced({ id, text }: PeerDocument): void {
    const was = this.rows.agreedOn(id)?.text ?? null;
    if (was === null || was === text) return;
    this.earlier.set(id, [...(this.earlier.get(id) ?? []), was].slice(-EARLIER));
  }

  private landedText(document: PeerDocument): void {
    const { id, text } = document;
    this.replaced(document);
    const row = this.rows.get(id);
    if (row?.kind !== "shared" && row?.kind !== "taken") return this.rows.settle(id);
    this.rows.set(id, { ...row, document: { ...row.document, text } });
  }

  // Pages that are here again after they were taken from this device, or that others have too.
  private welcome(): void {
    for (const id of this.arrived) {
      const row = this.rows.get(id);
      if (!row || !this.pages.has(id)) continue;
      if (row.kind === "taken") {
        const document = { ...row.document, trashed: row.left };
        this.rows.set(id, { kind: "shared", document });
      } else if (row.kind === "local") this.rows.set(id, null);
      else continue;
      this.touched?.add(id);
    }
  }

  // Changes made on this device since the last agreement, into the workspace. False while
  // an operation's files are still to be written: then the folder is between two states.
  private async capture(folder: PeerFolder): Promise<boolean> {
    this.welcome();
    const asked = this.touched;
    this.touched = new Set();
    if (asked?.size === 0) return true;
    let read;
    try {
      if (this.rows.isFresh) {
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
    this.rows.ordered();
    const { documents } = read;
    const stuck = new Set(read.stuck);
    for (const [id, row] of this.rows.interrupted) {
      const now = documents.get(id);
      if (now) this.rows.set(id, { kind: "shared", document: landedOf(row, now) });
      else this.rows.settle(id);
    }
    this.rows.interrupted.clear();
    // Taken away while nobody listened.
    if (!asked) {
      for (const [id, row] of this.rows) {
        if (row.kind === "shared" && !this.pages.knows(id)) this.gone(id);
      }
    }
    const changed: PeerDocument[] = [];
    const gone: string[] = [];
    for (const id of asked ?? new Set([...documents.keys(), ...this.rows.ids()])) {
      const now = documents.get(id);
      const row = this.rows.get(id);
      if (now) this.asking.delete(id);
      if (stuck.has(id) || this.pages.awaits(id)) this.touched.add(id);
      else if (row?.kind === "taken") this.captureTaken(row, now);
      else if (row?.kind === "local") {
        if (!now) this.rows.set(id, null);
        else if (row.why === "unplaced" || (row.why === "refused" && asked)) changed.push(now);
      } else if (!now) {
        if (row?.kind === "shared" && !row.document.trashed) gone.push(id);
        else this.captureGone(id, row, asked !== null || this.rows.isComplete);
      } else {
        const before = this.rows.agreedOn(id);
        if (!before || !same(before, now)) changed.push(now);
      }
    }
    this.captureAllGone(gone);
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
    let created = false;
    for (const now of changed) {
      const { id } = now;
      if (this.pages.has(id)) this.captureDocument(this.rows.agreedOn(id), now);
      else if (this.isShared(now.parentId) && this.pages.mayAddTo(now.parentId)) {
        this.captureNew(now);
        created = true;
      } else this.rows.set(id, { kind: "local", why: "unplaced" });
    }
    // What was under one of them may have a place now.
    if (created) this.retry("unplaced");
    return true;
  }

  // Many files gone at once are more often a folder that was moved, or a sync program's mistake.
  private captureAllGone(ids: readonly string[]): void {
    const isAsked = this.asking.size > 0;
    if (!isAsked && ids.length <= (this.options.deletesAtOnce ?? 25)) {
      for (const id of ids) this.captureGone(id, this.rows.get(id), true);
      return;
    }
    const before = this.asking.size;
    for (const id of ids) this.asking.add(id);
    if (this.asking.size > before) this.options.onManyDeleted?.([...this.asking]);
  }

  // Whether what is under this document can have a place in the workspace.
  private isShared(parentId: string | null): boolean {
    const row = parentId === null ? undefined : this.rows.get(parentId);
    return row?.kind !== "local" && row?.kind !== "taken";
  }

  private captureNew(now: PeerDocument): void {
    const { id, title, text, parentId, sortKey, trashed } = now;
    this.pages.create(id, {
      title,
      parent: parentId,
      order: sortKey,
      trashed,
      properties: now.properties ?? {},
      body: bodyOf(text),
      database: now.database ?? null,
    });
    this.agree(null, now);
  }

  private agree(before: PeerDocument | null, now: PeerDocument): void {
    const { id } = now;
    const database = now.database === undefined ? before?.database : now.database;
    const { properties: _, ...document } = now;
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
    if (!this.pages.has(id) || !this.mayPlace(id)) return;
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
    const isMoved = before?.parentId !== parentId;
    const mayMove =
      !isMoved ||
      (this.isShared(parentId) &&
        this.pages.mayAddTo(parentId) &&
        this.pages.keepsReaders(id, parentId));
    const at = mayMove ? { parent: parentId, order: sortKey } : {};
    if (!before) {
      if (this.removed.has(id)) this.place(id, { ...at, trashed });
      return;
    }
    const place: Partial<Place> = {};
    if (before.trashed !== trashed) place.trashed = trashed;
    if (!trashed && mayMove) {
      if (isMoved) place.parent = parentId;
      if (isMoved || before.sortKey !== sortKey) place.order = sortKey;
    }
    if (Object.keys(place).length) this.place(id, place);
  }

  // A change to a page the workspace has. Without an agreement (`before`) nobody can say who
  // changed what, so the page stays as it is and a file that says otherwise is kept beside it.
  private captureDocument(before: PeerDocument | null, now: PeerDocument): void {
    const { id, text } = now;
    this.capturePlace(before, now);
    const base = before ?? this.removed.get(id) ?? null;
    const page = this.workspace.document(id)?.text ?? null;
    const isEdited =
      text !== null && text !== base?.text && text !== page && withId(text, id) !== page;
    if (!base || !this.mayEdit(id)) {
      if (isEdited) this.rows.owe({ id, text, conflicts: [] });
    } else {
      const change: PageEdit = {};
      if (base.title !== now.title && !now.trashed) change.title = now.title;
      const was =
        base.text === null || text === null ? base.text : this.startOf(id, base.text, text);
      const [from, to] = [bodyOf(was), bodyOf(text)];
      if (from !== to) change.body = { from, to };
      // A file that is gone took its properties with it only when it had any to take.
      const properties = changedProperties(was, text ?? "", now.properties ?? {});
      if (properties && text !== base.text) change.properties = properties;
      const definition = base.database ?? null;
      if (now.database !== undefined && stableJson(definition) !== stableJson(now.database)) {
        change.database = { from: definition, to: now.database };
      }
      if (Object.keys(change).length) this.pages.edit(id, change);
    }
    this.agree(before, now);
  }

  private startOf(id: string, agreed: string, now: string): string {
    return now === agreed ? agreed : baseOf(agreed, this.earlier.get(id) ?? [], now);
  }

  // Makes the conflict copies that are due, and answers whether there were any.
  private async keepOwed(folder: PeerFolder): Promise<boolean> {
    let made = false;
    for (const [key, { id, text, conflicts }] of [...this.rows.owed]) {
      const row = this.rows.get(id);
      const isLeaving = row?.kind === "taken" && !row.left;
      if (this.pages.awaits(id) || isLeaving) continue;
      const isShared = this.pages.has(id);
      if (text !== "" && !(isShared && this.says(id, text))) {
        try {
          // Without a file here, one is still to be written, or it went with the page.
          const title = isShared && row?.kind !== "emptied" ? null : "Kept edit";
          // An id of its own: one that follows from the path is the same for a copy another device makes
          // of this page in the same second.
          const own = withId(withoutId(text, id), crypto.randomUUID());
          const copy = await folder.keepConflict(id, own, conflicts, title);
          if (copy === null) continue;
          if (title !== null || this.isReadOnly(id)) {
            this.rows.set(copy, { kind: "local", why: "copy" });
          }
          made = true;
        } catch (error) {
          this.onError(error);
          continue;
        }
      }
      this.rows.paid(key);
    }
    return made;
  }

  // Whether the page says all that `text` does.
  private says(id: string, text: string): boolean {
    const page = this.workspace.document(id)?.text ?? null;
    const properties = changedProperties(page, text, {})?.set ?? {};
    return bodyOf(page) === bodyOf(text) && Object.keys(properties).length === 0;
  }

  private place(id: string, change: Partial<Place>): void {
    this.pages.place(id, change);
    this.workspace.changed(id);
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
    if (this.workspace.takeMoved()) {
      for (const id of this.workspace.places().keys()) this.arrived.add(id);
    }
    const unkept = new Set([...this.rows.owed.values()].map((o) => o.id));
    const out: PeerDocument[] = [];
    for (const id of this.arrived) {
      if (this.pages.awaits(id) || this.asking.has(id)) continue;
      const wanted = this.workspace.document(id);
      const row = this.rows.get(id);
      const here = this.rows.agreedOn(id);
      if (!wanted || (here ? same(here, wanted) : wanted.trashed && row?.kind === "emptied")) {
        this.arrived.delete(id);
        continue;
      }
      // Here again since the folder was last read, which says first what its file holds.
      if (row?.kind === "taken" || row?.kind === "local") {
        this.wake();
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
