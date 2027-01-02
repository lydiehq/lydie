import { baseDefinitionOf, LydieError } from "@lydie/contract";
import type {
  AccessLevelValue as AccessLevel,
  DatabaseDefinition,
  DefinitionInput,
  Properties,
} from "@lydie/contract";
import { frontmatterBlock } from "@lydie/contract/files";
import { bodyVersion, createRuntime } from "@lydie/runtime";
import type { Db, DbTx, Runtime, RuntimeConfig } from "@lydie/runtime";
import { queries, queryDefinition } from "@lydie/store";
import type { PageCopy, PendingOperation, Store } from "@lydie/store";
import { backoffDelay, isApiError, REJECTED_KEY } from "@lydie/sync";
import type { ApiClient, RejectedChange } from "@lydie/sync";

import type { Page, PageEdit, Pages, PagesEvent, Place } from "./pages.ts";
import { mergeDefinition, stableJson } from "./text.ts";

export type CloudPagesOptions = {
  // The person's synced database, and the session's API client.
  store: Store;
  api: Pick<ApiClient, "post">;
  workspaceId: string;
  // What the app gives the runtime of its window: a file's change runs as the same operations.
  runtime: Pick<RuntimeConfig, "actor"> & Partial<Omit<RuntimeConfig, "db" | "search" | "ids">>;
  onError?: (error: unknown) => void;
};

type Step =
  | { kind: "create"; id: string; page: Page }
  | { kind: "edit"; id: string; change: PageEdit }
  | { kind: "place"; id: string; change: Partial<Place> };

// An operation of this peer's with words in it, until it is known what came of it.
type Sent = { doc: string; operation: string };

type Body = { markdown: string; version: string };

type Refusal = { isNew: boolean; text: string; operations: string[] };

const SENT = "sent:";
const WITH_WORDS = new Set(["doc.create", "doc.updateBody", "doc.setProperties"]);
const WITH_BODY = new Set(["doc.create", "doc.updateBody"]);
const FETCHED_AT_ONCE = 200;
const WITHHELD_MS = 2_000;
const WATCHED = [
  "documents",
  "access_scope_members",
  "body_versions",
  "document_grants",
  "databases",
  "database_properties",
  "database_views",
  "operation_log",
];

// The pages of a cloud workspace for a folder peer: rows from the synced database, filtered by access
// as they come; bodies fetched whenever `body_versions` says there is another; changes as operations of the
// runtime, which queues them in the operation log. An operation and what the peer keeps about it are
// one write.
export class CloudPages implements Pages {
  private readonly runtime: Runtime;
  private tx: DbTx | null = null;
  private pages = new Map<string, Page>();
  private copies = new Map<string, PageCopy>();
  private readonly bodies = new Map<string, Body>();
  private pending = new Set<string>();
  // Sent, and the answer fetched not yet.
  private readonly settling = new Set<string>();
  // The body version last asked about, so one that is not what the server answers is asked about once.
  private readonly asked = new Map<string, string>();
  // Pages whose text the server did not give, and when to ask again: their access went, and that is on its way.
  private readonly withheld = new Map<string, number>();
  // Raised by every change made here, so a body fetched before it is not taken for what came of it.
  private readonly epochs = new Map<string, number>();
  // Until they are given back, the operations they are of stay in what is stored: a run that ends before
  // that finds them again.
  private readonly refusals = new Map<string, Refusal>();
  private sent = new Map<string, Sent>();
  private steps: Step[] = [];
  private unsaved = new Map<string, string | null>();
  private values = new Map<string, string>();
  private readonly listeners = new Set<(event: PagesEvent) => void>();
  private turn: Promise<unknown> = Promise.resolve();
  private fetching: Promise<void> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private ready = false;
  private closed = false;
  private isRefreshing = false;
  private readonly closers: (() => void)[] = [];
  private readonly prefix: string;
  private readonly onError: (error: unknown) => void;

  private constructor(private readonly options: CloudPagesOptions) {
    const { store, workspaceId, runtime } = options;
    this.prefix = `folder:${workspaceId}:`;
    this.onError = options.onError ?? ((error) => console.error("[live-folder]", error));
    const { db } = store.ports;
    // Inside `save` everything runs in its one transaction.
    const joined: Db = {
      read: (fn) => (this.tx ? fn(this.tx) : db.read(fn)),
      write: (fn) => (this.tx ? fn(this.tx) : db.write(fn)),
    };
    this.runtime = createRuntime({ ...runtime, db: joined, search: store.ports.search });
  }

  static async open(options: CloudPagesOptions): Promise<CloudPages> {
    const pages = new CloudPages(options);
    await pages.start();
    return pages;
  }

  async start(): Promise<void> {
    const { store, workspaceId } = this.options;
    const stream = await store.db.syncStream("body_versions").subscribe();
    this.closers.push(() => stream.unsubscribe());
    for (const [key, value] of await store.meta.list(this.prefix)) {
      const name = key.slice(this.prefix.length);
      if (name.startsWith(SENT)) this.sent.set(name.slice(SENT.length), JSON.parse(value) as Sent);
      else this.values.set(name, value);
    }
    for (const { id, markdown, version } of await store.query(queries.bodies(workspaceId))) {
      this.bodies.set(id, { markdown, version });
    }
    const isReady = () =>
      store.db.currentStatus.forStream(stream)?.subscription.hasSynced === true &&
      store.db.currentStatus.hasSynced === true;
    this.ready = isReady();
    const off = store.status.subscribe(() => {
      if (this.ready || !isReady()) return;
      this.ready = true;
      this.refreshSoon();
    });
    const abort = new AbortController();
    store.db.onChange(
      { onChange: () => this.refreshSoon() },
      { tables: WATCHED, throttleMs: 30, signal: abort.signal },
    );
    this.closers.push(off, () => abort.abort());
    await this.alone(() => this.refresh());
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.retry) clearTimeout(this.retry);
    for (const close of this.closers.splice(0)) close();
    await this.fetching;
    await this.turn;
  }

  async whenComplete(): Promise<void> {
    while (!this.ready || this.wanted().length || this.copies.size !== this.pages.size) {
      await new Promise<void>((resolve) => {
        const off = this.onAny(() => (off(), resolve()));
      });
    }
  }

  private readonly anyListeners = new Set<() => void>();
  private onAny(listener: () => void): () => void {
    this.anyListeners.add(listener);
    return () => this.anyListeners.delete(listener);
  }

  // Nothing sent, asked for or waited for.
  get idle(): boolean {
    return !this.fetching && !this.isRefreshing && !this.wanted().length && !this.sent.size;
  }

  // ---- Pages

  ids() {
    return this.pages.keys();
  }

  has(id: string): boolean {
    return this.pages.has(id);
  }

  knows(id: string): boolean {
    return this.pages.has(id) || this.copies.has(id);
  }

  get(id: string): Page | null {
    return this.pages.get(id) ?? null;
  }

  awaits(id: string): boolean {
    const isWithoutText = this.copies.has(id) && !this.pages.has(id);
    return this.pending.has(id) || this.settling.has(id) || isWithoutText;
  }

  isReady(): boolean {
    return this.ready;
  }

  level(id: string): AccessLevel | null {
    return this.copies.get(id)?.access.level ?? null;
  }

  private mayChange(id: string): boolean {
    const level = this.level(id);
    return this.pages.has(id) && level !== "view" && level !== "comment";
  }

  mayWrite(id: string): boolean {
    return this.mayChange(id) && !this.pages.get(id)!.trashed;
  }

  mayPlace(id: string): boolean {
    return this.mayChange(id);
  }

  mayAddTo(parent: string | null): boolean {
    return parent === null || this.mayWrite(parent);
  }

  keepsReaders(id: string, parent: string | null): boolean {
    const from = this.pages.get(id)?.parent ?? null;
    const space = this.spaceOf(id);
    return this.readersUnder(from, space) === this.readersUnder(parent, space);
  }

  private spaceOf(id: string): string {
    const access = this.copies.get(id)?.access;
    return access?.teamspaceId ?? access?.privateOwnerId ?? "";
  }

  // Who reads what is under `parent`, as the page that decides it: the nearest one shared apart.
  private readersUnder(parent: string | null, space: string): string {
    const seen = new Set<string>();
    for (let at = parent; at !== null && !seen.has(at);) {
      seen.add(at);
      const copy = this.copies.get(at);
      if (!copy && !this.pages.has(at)) return `hidden:${at}`;
      if (copy && (copy.hasGrants || copy.access.restricted)) return `page:${at}`;
      const next = this.pages.get(at)?.parent ?? copy?.document.parentId ?? null;
      if (next === null) return `space:${this.spaceOf(at) || space}`;
      at = next;
    }
    return `space:${space}`;
  }

  create(id: string, page: Page): void {
    this.steps.push({ kind: "create", id, page });
    this.pages.set(id, page);
  }

  edit(id: string, change: PageEdit): void {
    const page = { ...this.pages.get(id)! };
    if (change.title !== undefined) page.title = change.title;
    if (change.properties) page.properties = withChange(page.properties, change.properties);
    if (change.body) page.body = change.body.to;
    if (change.database) {
      const { from, to } = change.database;
      page.database = to && mergeDefinition(from, to, page.database);
      change = { ...change, database: { from: page.database, to: page.database } };
    }
    this.steps.push({ kind: "edit", id, change });
    this.pages.set(id, page);
  }

  place(id: string, change: Partial<Place>): void {
    this.steps.push({ kind: "place", id, change });
    this.pages.set(id, { ...this.pages.get(id)!, ...change });
  }

  keep(key: string, value: string | null): void {
    if (value === null) this.values.delete(key);
    else this.values.set(key, value);
    this.unsaved.set(key, value);
  }

  kept(prefix: string): Map<string, string> {
    return new Map([...this.values].filter(([key]) => key.startsWith(prefix)));
  }

  subscribe(listener: (event: PagesEvent) => void): () => void {
    this.listeners.add(listener);
    if (this.refusals.size) this.refreshSoon();
    return () => this.listeners.delete(listener);
  }

  private emit(event: PagesEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  // ---- Changes made here

  save(): Promise<void> {
    return this.alone(async () => {
      if (!this.steps.length && !this.unsaved.size) return;
      const [steps, unsaved] = [this.steps, this.unsaved];
      [this.steps, this.unsaved] = [[], new Map()];
      const failed: Step[] = [];
      const sent = new Map<string, Sent>();
      try {
        await this.options.store.ports.db.write(async (tx) => {
          failed.length = 0;
          sent.clear();
          this.tx = tx;
          const { append } = tx.oplog;
          tx.oplog.append = async (entry) => {
            await append.call(tx.oplog, entry);
            const doc = (entry.input as { id?: unknown }).id;
            if (WITH_WORDS.has(entry.operation) && typeof doc === "string") {
              sent.set(entry.id, { doc, operation: entry.operation });
            }
          };
          try {
            for (const step of steps) {
              const before = new Map(sent);
              try {
                await tx.savepoint!(() => this.run(tx, step));
              } catch (error) {
                // No longer possible: the page is in the trash by now, or what it was to go under.
                if (!(error instanceof LydieError) || error.code === "internal") throw error;
                sent.clear();
                for (const [id, entry] of before) sent.set(id, entry);
                failed.push(step);
              }
            }
            for (const [key, value] of unsaved) await tx.meta!.set(this.prefix + key, value);
            for (const [id, entry] of sent) {
              await tx.meta!.set(`${this.prefix}${SENT}${id}`, JSON.stringify(entry));
            }
          } finally {
            this.tx = null;
          }
        });
      } catch (error) {
        this.steps = [...steps, ...this.steps];
        this.unsaved = new Map([...unsaved, ...this.unsaved]);
        throw error;
      }
      for (const [id, entry] of sent) {
        this.sent.set(id, entry);
        if (WITH_BODY.has(entry.operation)) this.pending.add(entry.doc);
      }
      for (const step of steps) {
        this.epochs.set(step.id, (this.epochs.get(step.id) ?? 0) + 1);
        const body = step.kind === "create" ? step.page.body : bodyIn(step);
        if (body !== null && !failed.includes(step)) {
          this.bodies.set(step.id, { markdown: body, version: bodyVersion(body) });
        }
      }
      if (steps.length) await this.refresh();
      for (const step of failed) {
        const isNew = step.kind === "create";
        if (isNew) this.emit({ type: "refused", id: step.id, isNew, text: null });
        else if (step.kind === "edit") {
          const text = textOf(step.change.properties?.set, step.change.body?.to);
          this.emit({ type: "refused", id: step.id, isNew, text });
        }
      }
    });
  }

  private async run(tx: DbTx, step: Step): Promise<void> {
    const exec = (id: string, input: unknown) =>
      this.runtime.execute(id as never, input as never, { history: false });
    const { id } = step;
    if (step.kind === "create") {
      const { title, parent, order, body, database, trashed } = step.page;
      const { properties, numbers } = await this.numbered(tx, step.page);
      await exec("doc.create", {
        workspaceId: this.options.workspaceId,
        id,
        title,
        parentId: parent,
        sortKey: order,
        properties,
        ...(body === "" ? {} : { markdown: body }),
      });
      if (parent && Object.keys(numbers).length) {
        await exec("database.setValues", { databaseId: parent, rowIds: [id], set: numbers });
      }
      if (database) await this.define(tx, exec, id, database);
      if (trashed) await exec("doc.delete", { id });
    } else if (step.kind === "edit") {
      const { title, properties, body, database } = step.change;
      if (title !== undefined) await exec("doc.rename", { id, title });
      if (properties) await exec("doc.setProperties", { id, ...properties });
      if (body) {
        // The runtime sends what this device has of the page as the base of the merge. That may be newer
        // than what the file was made from, and what others wrote in between would be taken back.
        const base = { markdown: body.from, version: bodyVersion(body.from) };
        await tx.bodies.put(id, this.options.workspaceId, base, new Date().toISOString());
        await exec("doc.updateBody", { id, markdown: body.to });
      }
      if (database) {
        if (database.to) await this.define(tx, exec, id, database.to);
        else await exec("database.delete", { id });
      }
    } else {
      const { trashed, parent, order } = step.change;
      if (trashed === true) return void (await exec("doc.delete", { id }));
      if (trashed === false) await exec("doc.restore", { id });
      if (parent === undefined && order === undefined) return;
      const doc = await tx.docs.get(id);
      const parentId = parent === undefined ? (doc?.parentId ?? null) : parent;
      await exec("doc.move", { id, parentId, ...(order === undefined ? {} : { sortKey: order }) });
    }
  }

  // A row made as a file gets its numbers as one made in the app: this device proposes the next, or the one
  // the file has, and the server gives another when that is taken.
  private async numbered(tx: DbTx, { parent, properties }: Page) {
    const rest: Properties = { ...properties };
    const numbers: Record<string, number> = {};
    const columns = parent ? await tx.databases!.properties(parent) : [];
    for (const { id, key, type } of columns) {
      if (type !== "uniqueId") continue;
      const own = rest[key];
      delete rest[key];
      numbers[id] = typeof own === "number" ? own : await tx.databases!.nextUniqueId(parent!, key);
    }
    return { properties: rest, numbers };
  }

  private async define(
    tx: DbTx,
    exec: (id: string, input: unknown) => Promise<unknown>,
    id: string,
    definition: DefinitionInput,
  ): Promise<void> {
    const known = await tx.databases!.get(id);
    if (known?.deletedAt) await exec("database.restore", { id });
    if (!known) {
      const title = definition.properties.find((p) => p.type === "title");
      const view = definition.views[0];
      await exec("database.create", {
        workspaceId: this.options.workspaceId,
        documentId: id,
        ...(title ? { titlePropertyId: title.id } : {}),
        ...(view ? { viewId: view.id, viewType: view.type } : {}),
      });
    }
    await exec("database.setDefinition", { id, definition });
  }

  // ---- What comes from the server

  private alone<T>(task: () => Promise<T>): Promise<T> {
    const done = this.turn.then(task);
    this.turn = done.catch(() => {});
    return done;
  }

  private refreshSoon(): void {
    if (this.isRefreshing || this.closed) return;
    this.isRefreshing = true;
    void this.alone(async () => {
      this.isRefreshing = false;
      if (!this.closed) await this.refresh();
    }).catch((error: unknown) => this.onError(error));
  }

  private async refresh(): Promise<void> {
    // Changes not saved yet are in `pages` only: `save` comes back here.
    if (this.steps.length) return;
    const { store, workspaceId } = this.options;
    // The queue before the rows: one that left it in between is found gone the next time.
    const queue = await store.query(queries.pendingOperations());
    const copies = await store.query(queries.pageCopies(workspaceId));
    const definitions = new Map<string, DatabaseDefinition>();
    for (const { id } of await store.query(queries.databases(workspaceId))) {
      const [definition] = await queryDefinition(store, id);
      if (definition) definitions.set(id, definition);
    }
    if (this.steps.length) return;
    await this.settle(queue);

    const before = { copies: this.copies, pages: this.pages };
    this.copies = new Map();
    this.pages = new Map();
    const changed = new Set<string>();
    const levels = new Set<string>();
    for (const copy of copies) {
      const { id } = copy.document;
      // A page with a scope is the server's, and without a level in it not this person's to read.
      if (copy.access.scopeId && !copy.access.level) continue;
      this.copies.set(id, copy);
      const known = before.copies.get(id);
      if (known && known.access.level !== copy.access.level) levels.add(id);
      if (!this.bodies.has(id) && (copy.bodyVersion || this.withheld.has(id))) continue;
      const was = before.pages.get(id);
      const page = pageOf(copy, this.bodies.get(id)?.markdown ?? "", definitions.get(id));
      const isSame = was !== undefined && stableJson(was) === stableJson(page);
      this.pages.set(id, isSame ? was : page);
      if (!isSame || (this.settled.has(id) && !this.awaits(id))) changed.add(id);
    }
    const gone = [...before.copies.keys()].filter(
      (id) => !this.copies.has(id) && before.copies.get(id)!.access.level !== null,
    );
    for (const id of gone) {
      this.settling.delete(id);
      this.bodies.delete(id);
      this.asked.delete(id);
      this.withheld.delete(id);
    }
    for (const id of [...this.settling]) if (!this.copies.has(id)) this.settling.delete(id);
    for (const id of [...this.settled]) if (!this.awaits(id)) this.settled.delete(id);
    if (changed.size) this.emit({ type: "changed", ids: changed });
    if (levels.size) this.emit({ type: "level", ids: levels });
    if (gone.length) this.emit({ type: "gone", ids: gone });
    this.handBack();
    this.fetch();
    for (const listener of [...this.anyListeners]) listener();
  }

  // Pages that were waited for and have their answer: the peer looks at them again.
  private readonly settled = new Set<string>();

  // Operations that left the queue: the server has taken them, or refused them.
  private async settle(queue: readonly PendingOperation[]): Promise<void> {
    const queued = new Set(queue.map((o) => o.id));
    this.pending = new Set(
      queue.flatMap((o) => (WITH_BODY.has(o.operation) && o.documentId ? [o.documentId] : [])),
    );
    const done = [...this.sent].filter(([id]) => !queued.has(id));
    if (!done.length) return;
    const saved = await this.options.store.meta.get(REJECTED_KEY);
    const rejected = new Map(
      (saved ? (JSON.parse(saved) as RejectedChange[]) : []).map((r) => [r.operationId, r]),
    );
    for (const [operationId, { doc, operation }] of done) {
      this.sent.delete(operationId);
      this.settled.add(doc);
      if (WITH_BODY.has(operation)) this.settling.add(doc);
      const refusal = rejected.get(operationId);
      if (!refusal) {
        this.unsaved.set(SENT + operationId, null);
        continue;
      }
      this.settling.add(doc);
      const input = refusal.input as { markdown?: string; set?: Properties };
      const earlier = this.refusals.get(doc);
      const body = input.markdown ?? (earlier ? undefined : "");
      this.refusals.set(doc, {
        isNew: operation === "doc.create" || earlier?.isNew === true,
        text: textOf(input.set, body) ?? earlier?.text ?? "",
        operations: [...(earlier?.operations ?? []), operationId],
      });
    }
  }

  // A refused edit is given back once the page is here as it is without it.
  private handBack(): void {
    if (!this.listeners.size) return;
    for (const [id, { isNew, text, operations }] of [...this.refusals]) {
      if (this.awaits(id)) continue;
      this.refusals.delete(id);
      for (const operation of operations) this.unsaved.set(SENT + operation, null);
      this.emit({ type: "refused", id, isNew, text });
    }
  }

  private wanted(): string[] {
    const out: string[] = [];
    for (const [id, { bodyVersion: version }] of this.copies) {
      if (this.pending.has(id) || (this.withheld.get(id) ?? 0) > performance.now()) continue;
      const isBehind =
        version !== null &&
        version !== this.bodies.get(id)?.version &&
        (version !== this.asked.get(id) || !this.bodies.has(id));
      if (this.settling.has(id) || isBehind) out.push(id);
    }
    return out;
  }

  private fetch(): void {
    if (this.fetching || this.retry || this.closed || !this.wanted().length) return;
    this.fetching = this.fetchAll()
      .then(
        () => {
          this.attempt = 0;
        },
        (error: unknown) => {
          if (!isApiError(error) || !error.retryable) this.onError(error);
          if (this.closed) return;
          this.retry = setTimeout(
            () => {
              this.retry = null;
              this.fetch();
            },
            backoffDelay(this.attempt++, { baseMs: 250, maxMs: 15_000 }),
          );
        },
      )
      .finally(() => {
        this.fetching = null;
        this.refreshSoon();
      });
  }

  private async fetchAll(): Promise<void> {
    const { api, store, workspaceId } = this.options;
    let refreshed = performance.now();
    for (let ids = this.wanted(); ids.length && !this.closed; ids = this.wanted()) {
      const part = ids.slice(0, FETCHED_AT_ONCE);
      const epochs = new Map(part.map((id) => [id, this.epochs.get(id) ?? 0]));
      const versions = new Map(part.map((id) => [id, this.copies.get(id)?.bodyVersion ?? ""]));
      const { bodies } = await api.post<{ bodies: ({ id: string } & Body)[] }>(
        "/v1/documents/bodies",
        { ids: part },
      );
      const given = new Map(bodies.map(({ id, markdown, version }) => [id, { markdown, version }]));
      await this.alone(async () => {
        const current = part.filter(
          (id) => epochs.get(id) === (this.epochs.get(id) ?? 0) && !this.pending.has(id),
        );
        const updatedAt = new Date().toISOString();
        const rows = current.flatMap((id) => {
          const body = given.get(id);
          return body ? [{ id, workspaceId, body, updatedAt }] : [];
        });
        await store.ports.db.write((tx) => tx.bodies.putMany!(rows));
        for (const id of current) {
          const body = given.get(id);
          if (body) {
            this.bodies.set(id, body);
            this.withheld.delete(id);
          } else {
            // What is here may be an edit the server refused, which is not what the page says.
            this.bodies.delete(id);
            this.withheld.set(id, performance.now() + WITHHELD_MS);
            setTimeout(() => this.refreshSoon(), WITHHELD_MS);
          }
          this.asked.set(id, versions.get(id)!);
          this.settling.delete(id);
        }
        // Every row is read again each time, so not after every part of a first copy.
        if (this.wanted().length && performance.now() - refreshed < 1_000) return;
        await this.refresh();
        refreshed = performance.now();
      });
    }
  }
}

const bodyIn = (step: Step) => (step.kind === "edit" ? (step.change.body?.to ?? null) : null);

function withChange(from: Properties, { set, unset }: { set: Properties; unset: string[] }) {
  const out: Properties = { ...from, ...set };
  for (const key of unset) delete out[key];
  return out;
}

// What was written, as a file's text.
function textOf(set: Properties | undefined, body: string | undefined): string | null {
  const head = set && Object.keys(set).length ? frontmatterBlock(set) : "";
  return head || body !== undefined ? head + (body ?? "") : null;
}

function pageOf(copy: PageCopy, body: string, definition: DatabaseDefinition | undefined): Page {
  const { title, parentId, sortKey, deletedAt, properties } = copy.document;
  let database: DefinitionInput | null = null;
  if (definition) {
    const { config, properties: columns, views } = baseDefinitionOf(definition);
    database = { config, properties: [...columns], views: [...views] };
  }
  return {
    title,
    parent: parentId,
    order: sortKey,
    trashed: deletedAt !== null,
    properties,
    body,
    database,
  };
}
