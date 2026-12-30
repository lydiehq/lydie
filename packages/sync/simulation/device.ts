// A device with the app on it: its disk, its key chain, its network, and the app itself, put together
// from this package as the apps put it together. What a person does here goes through the runtime and
// the editor; the notes kept beside it are what the checks at the end go by.
import { LYDIE_VERSION, operations } from "@lydie/contract";
import type { Operations } from "@lydie/contract";
import { coreHandlers, createRuntime } from "@lydie/runtime";
import type { Handlers, Runtime } from "@lydie/runtime";
import { createStore } from "@lydie/store";

import {
  createSignedOutUsers,
  forgetSignedOutUsers,
  hasUnsyncedChanges,
} from "../src/account-data.ts";
import { colourFor, createHostedBackendParts } from "../src/hosted.ts";
import type { HostedParts } from "../src/hosted.ts";
import { createSession, hostedDatabaseName } from "../src/session.ts";
import type { Session } from "../src/session.ts";
import type { SecretStorage } from "../src/types.ts";
import { DiskFile, SimulatedDatabase } from "./disk.ts";
import type { Violation } from "./facts.ts";
import { Link } from "./network.ts";
import { openOnPhone, openOnWeb } from "./page.ts";
import type { OpenPage } from "./page.ts";
import type { Act } from "./plan.ts";
import { PASSWORD, WORKSPACE } from "./server.ts";
import type { SimulatedServer } from "./server.ts";
import type { EditorKind } from "./typist.ts";
import type { Process, World } from "./world.ts";

export const BASE = "http://core.test";

type App = {
  process: Process;
  session: Session;
  parts: HostedParts<Runtime<Operations>> | null;
  pages: Map<string, Promise<OpenPage>>;
  isLeaving: boolean;
  isOpening: boolean;
  isSigningIn: boolean;
  // Since when it is suspended: it writes nothing down from then on.
  asleepAt: number | null;
  // Things a person did that are not done yet.
  busy: number;
};

// Something typed, by its own words: they are nowhere else.
export type Typed = {
  text: string;
  page: string;
  user: string;
  // When the core had it; null while it is on its way there.
  at: number | null;
  // The run of the app it was typed in.
  run: string;
  gone: string | null;
};

const registry = Object.fromEntries(
  Object.entries(operations).filter(([id]) => id in coreHandlers),
) as unknown as Operations;
// As the phone: a hosted page's text is never written as Markdown.
const withoutBodies: Handlers<Operations> = {
  "doc.updateBody": () => Promise.reject(new Error("Not here")),
};

export const LEAK_MS = 45_000;

type Step = { undo: { id: string; title: string } | null };

export class Device {
  readonly link: Link;
  readonly files = new Map<string, DiskFile>();
  readonly secrets = new Map<string, string>();
  readonly blobs = new Map<string, Uint8Array>();
  app: App | null = null;
  readonly typed: Typed[] = [];
  // When each run of the app was ended without warning, and when the disk had last refused a write.
  readonly kills = new Map<string, { at: number; refusedAt: number }>();
  readonly violations: Violation[] = [];
  private launches = 0;
  private count = 0;
  private names = 0;
  private undoable: Step[] = [];
  // What a person does is done one thing after another.
  private doing: Promise<unknown> = Promise.resolve();

  constructor(
    readonly world: World,
    private readonly server: SimulatedServer,
    readonly name: string,
    public user: string,
    private readonly skew: number,
    private readonly editor: EditorKind = "web",
    // Nothing goes wrong around it but what no one need hear of.
    private readonly isCalm = false,
  ) {
    this.link = new Link(world, name, server);
  }

  private readonly kv: SecretStorage = {
    get: async (key) => this.secrets.get(key) ?? null,
    set: async (key, value) => void this.secrets.set(key, value),
    delete: async (key) => void this.secrets.delete(key),
  };

  file(user: string): DiskFile {
    const name = hostedDatabaseName(user);
    let file = this.files.get(name);
    if (!file) this.files.set(name, (file = new DiskFile(this.world, `${this.name} ${name}`)));
    return file;
  }
  get busy() {
    return this.app?.busy ?? 0;
  }
  get store() {
    return this.app?.parts?.store ?? null;
  }

  // MARK: the app

  launch(): Promise<void> {
    if (this.app) return Promise.resolve();
    const process: Process = {
      name: `${this.name}#${++this.launches}`,
      alive: true,
      skew: this.skew,
      fetch: this.link.fetch,
    };
    this.undoable = [];
    return this.world.as(process, async () => {
      const session = createSession({
        baseUrl: BASE,
        secrets: this.kv,
        version: LYDIE_VERSION,
        fetch: this.link.fetch,
        revokeLater: true,
      });
      const app: App = {
        process,
        session,
        parts: null,
        pages: new Map(),
        isLeaving: false,
        isOpening: false,
        isSigningIn: false,
        asleepAt: null,
        busy: 0,
      };
      this.app = app;
      await session.load();
      void session.check();
      const state = session.state.get();
      await this.forget(session);
      if (state.status !== "signed-out") {
        this.user = state.user.id;
        await this.openWorkspace(app);
      }
    });
  }

  private async openWorkspace(app: App) {
    app.isOpening = true;
    try {
      await this.openParts(app);
    } finally {
      app.isOpening = false;
    }
  }
  private async openParts(app: App) {
    const { blobs } = this;
    const parts = await createHostedBackendParts({
      scope: { kind: "hosted", workspaceId: WORKSPACE },
      baseUrl: BASE,
      version: LYDIE_VERSION,
      session: app.session,
      secrets: this.kv,
      openStore: async () => {
        const database = new SimulatedDatabase(this.file(app.session.user()!.id), this.link.fetch);
        return createStore(database, { maintenanceDelayMs: 2 ** 31 });
      },
      yjs: (_user, store) => store.yjs,
      blob: {
        put: async (key, data) => void blobs.set(key, data),
        get: async (key) => blobs.get(key) ?? null,
        delete: async (key) => void blobs.delete(key),
      },
      WebSocketPolyfill: this.link.webSocket(),
      createRuntime: ({ store, actor, versions }) =>
        createRuntime<Operations>({
          ...store.ports,
          registry,
          handlers: withoutBodies,
          actor,
          versions,
        }),
    });
    if (this.app !== app) return;
    app.parts = parts;
    let hasSynced = false;
    parts.status.subscribe(({ state, error }) => {
      // Killed: nobody sees what its last requests came to.
      if (app.isLeaving || !app.process.alive) return;
      hasSynced ||= state === "synced";
      const isTold = state === "error" || state === "offline" || state === "auth-expired";
      const isExpiry = state === "error" && /PSYNC_S21/.test(error ?? "");
      if (isExpiry || (this.isCalm && hasSynced && isTold))
        this.violations.push({
          kind: "a passing fault is told",
          detail: `${app.process.name} at ${Math.round(this.world.now)}: ${state}, ${error}`,
        });
    });
    await parts.start();
  }

  suspend(): void {
    const { app } = this;
    if (!app || app.isLeaving || app.process.asleep) return;
    app.process.asleep = [];
    app.asleepAt = this.world.now;
  }
  resume(): void {
    const { app } = this;
    if (!app?.process.asleep) return;
    this.world.as(app.process, () => this.link.cut());
    app.asleepAt = null;
    this.world.wake(app.process);
  }

  // The process is ended: nothing it had under way comes to its end.
  kill(): void {
    const { app } = this;
    if (!app) return;
    this.app = null;
    const refusedAt = Math.max(...[...this.files.values()].map((file) => file.refusedAt));
    const { asleepAt } = app;
    this.kills.set(app.process.name, { at: asleepAt ?? this.world.now, refusedAt });
    this.world.kill(app.process);
    this.link.cut();
    for (const file of this.files.values()) file.crash();
    this.doing = Promise.resolve();
  }

  // The app is closed as it should be, and then may have nothing left to do.
  async quit(): Promise<void> {
    const { app } = this;
    if (!app || app.isLeaving) return;
    // Still opening: nothing to close in order yet.
    if (!app.parts || app.isOpening) return this.kill();
    app.isLeaving = true;
    await this.world.as(app.process, async () => {
      await this.closePages(app);
      await app.parts?.close();
      await this.world.wait(1);
    });
    app.process.isClosed = true;
    if (this.app !== app) return;
    this.app = null;
    this.doing = Promise.resolve();
    // One that fires once more and finds nothing to do is no leak: PowerSync leaves some of those.
    this.world.schedule(
      LEAK_MS,
      () => {
        const kept = this.world.timersOf(app.process);
        if (kept.length > 0)
          this.violations.push({
            kind: "a timer outlives the app",
            detail: `${app.process.name}: ${kept.length}\n${kept[0]!.origin ?? ""}`,
          });
        const sockets = this.link.openBy(app.process);
        if (sockets > 0)
          this.violations.push({
            kind: "a socket outlives the app",
            detail: `${app.process.name}: ${sockets}`,
          });
        for (const { owner, what, detail } of this.world.late)
          if (owner === app.process)
            this.violations.push({
              kind: `a ${what} outlives the app`,
              detail: `${app.process.name}: ${detail.slice(0, 200)}`,
            });
        this.world.kill(app.process);
      },
      "io",
      this.server.process,
    );
  }

  private async forget(session: Session): Promise<void> {
    const state = session.state.get();
    const { removed } = await forgetSignedOutUsers({
      kv: this.kv,
      currentUserId: state.status === "signed-out" ? null : state.user.id,
      unsynced: async (user) => {
        if (!this.file(user).exists) return false;
        const store = await createStore(new SimulatedDatabase(this.file(user), this.link.fetch), {
          maintenanceDelayMs: 2 ** 31,
        });
        try {
          return await hasUnsyncedChanges(store, store.yjs);
        } finally {
          await store.close();
        }
      },
      remove: async (user) => this.file(user).remove(),
    });
    for (const user of removed) this.forgetTyped(user);
  }

  private forgetTyped(user: string) {
    for (const typed of this.typed) if (typed.user === user) typed.gone ??= "discarded";
  }

  async signOut(discard: boolean): Promise<void> {
    const { app } = this;
    const user = app?.session.user();
    if (!app || !user || !app.parts || app.isLeaving || app.isOpening) return;
    if (!discard) {
      await app.parts.collab?.flush();
      if (await hasUnsyncedChanges(app.parts.store, app.parts.store.yjs)) return;
      // The app was quit meanwhile.
      if (app.isLeaving) return;
    }
    app.isLeaving = true;
    await this.closePages(app);
    await app.parts.close();
    app.parts = null;
    app.isLeaving = false;
    if (discard) this.forgetTyped(user.id);
    await createSignedOutUsers(this.kv).add(user.id, { deleted: discard });
    await app.session.signOut();
    await this.forget(app.session);
    this.undoable = [];
  }
  async signIn(user: string): Promise<void> {
    const { app } = this;
    if (!app || app.isLeaving) return;
    const state = app.session.state.get();
    // A session that ended is taken up again by the same person.
    if (state.status === "signed-in" || app.isSigningIn) return;
    const id = state.status === "expired" ? state.user.id : user;
    app.isSigningIn = true;
    try {
      await app.session.signIn({ email: `${id}@x`, password: PASSWORD });
    } finally {
      app.isSigningIn = false;
    }
    this.user = id;
    if (!app.parts) await this.openWorkspace(app);
  }

  // MARK: what a person does

  // Starts it; the plan does not wait. An action that fails says so to the person, which is all right:
  // what matters is what it leaves.
  act(act: Act): void {
    const { app } = this;
    if (!app || app.process.asleep) return;
    app.busy++;
    this.doing = this.doing.then(async () => {
      const said = await this.world
        .as(app.process, () => this.perform(app, act))
        .then(
          () => "",
          (error: unknown) => ` failed: ${(error as Error).message.split("\n")[0]}`,
        );
      this.world.note(`${app.process.name} ${act.do}${said}`);
      app.busy--;
    });
  }

  // Typed text begins and ends with a letter nothing else has: the editor finds out what was erased by
  // comparing texts, and of two that begin alike it may keep the beginning of the other one.
  private words(): string {
    const letter = String.fromCodePoint(0x4e00 + Number(this.name.slice(1)) * 1000 + ++this.count);
    return `${letter}${this.name}.${this.count}${letter}`;
  }

  private rows(sql: string): { id: string }[] {
    const { store } = this;
    return store ? (this.file(this.user).read(sql) as { id: string }[]) : [];
  }
  private pick(share: number, trashed = false): string | null {
    const pages = this.rows(
      `SELECT id FROM documents WHERE deleted_at IS ${trashed ? "NOT" : ""} NULL ORDER BY title, id`,
    );
    return pages[Math.floor(share * pages.length)]?.id ?? null;
  }
  // Said once and nowhere else.
  private word(kind: string): string {
    return `${kind}-${this.name}-${++this.names}`;
  }

  private async perform(app: App, act: Act): Promise<void> {
    const { parts } = app;
    if (act.do === "sign out") return this.signOut(act.discard);
    if (!parts || app.isLeaving) return;
    const { runtime, sync, collab } = parts;
    const run = async (id: string, input: object, step: Step = { undo: null }) => {
      // What changes nothing, as a move to where the page is, leaves nothing to undo.
      let isStep = false;
      const stop = runtime.history.subscribe(() => (isStep = true));
      try {
        return (await runtime.execute(id as "doc.create", input as never)) as { id: string };
      } finally {
        stop();
        if (isStep) this.undoable.push(step);
      }
    };
    switch (act.do) {
      case "create": {
        const parentId = act.under === null ? null : this.pick(act.under);
        const place = parentId === null && act.isPrivate ? { teamspaceId: null } : {};
        await run("doc.create", {
          workspaceId: WORKSPACE,
          parentId,
          title: this.word("page"),
          ...place,
        });
        return;
      }
      case "rename": {
        const id = this.pick(act.page);
        const title = this.word("title");
        if (id) await run("doc.rename", { id, title }, { undo: { id, title } });
        return;
      }
      case "move": {
        const id = this.pick(act.page);
        const parentId = act.under === null ? null : this.pick(act.under);
        if (id) await run("doc.move", { id, parentId });
        return;
      }
      case "trash":
      case "purge": {
        const id = this.pick(act.page, act.do === "purge");
        if (!id) return;
        if (act.do === "trash") return void (await run("doc.delete", { id }));
        // Not on the undo stack.
        await runtime.execute("doc.purge", { id });
        // Whoever deletes a page for good means its text too.
        const left = new Set(this.rows("SELECT id FROM documents").map((row) => row.id));
        for (const typed of this.typed) if (!left.has(typed.page)) typed.gone ??= "purged";
        return;
      }
      case "restore": {
        const id = this.pick(act.page, true);
        if (id) await run("doc.restore", { id });
        return;
      }
      case "comment": {
        const documentId = this.pick(act.page);
        if (documentId)
          await run("thread.create", { documentId, kind: "comment", body: this.word("comment") });
        return;
      }
      case "resolve": {
        const threads = this.rows("SELECT id FROM threads WHERE deleted_at IS NULL ORDER BY body");
        const thread = threads[Math.floor(act.thread * threads.length)];
        if (thread) await run("thread.resolve", { id: thread.id });
        return;
      }
      case "set property": {
        const id = this.pick(act.page);
        if (id) await run("doc.setProperties", { id, set: { said: this.word("value") } });
        return;
      }
      case "make collection": {
        const documentId = this.pick(act.page);
        if (documentId) await run("database.create", { workspaceId: WORKSPACE, documentId });
        return;
      }
      case "add row": {
        const all = this.rows("SELECT id FROM databases WHERE deleted_at IS NULL ORDER BY id");
        const database = all[Math.floor(act.page * all.length)];
        if (database)
          await run("database.createRow", { databaseId: database.id, title: this.word("row") });
        return;
      }
      case "attach": {
        const documentId = this.pick(act.page);
        if (!documentId) return;
        const filename = `${this.word("file")}.png`;
        const data = new TextEncoder().encode(filename);
        const sha256 = new Bun.CryptoHasher("sha256").update(data).digest("hex");
        this.blobs.set(sha256, data);
        const input = { workspaceId: WORKSPACE, documentId, filename, sha256 };
        await run("attachment.create", { ...input, contentType: act.type, size: data.length });
        return;
      }
      case "undo": {
        const step = this.undoable.pop();
        const title = (id: string) =>
          (this.file(this.user).read("SELECT title FROM documents WHERE id = ?", id)[0]?.title ??
            null) as string | null;
        const before = step?.undo ? title(step.undo.id) : null;
        await runtime.history.undo();
        if (!step?.undo || before === null || before === step.undo.title) return;
        const after = title(step.undo.id);
        if (after !== null && after !== before)
          this.violations.push({
            kind: "undo took back someone else's change",
            detail: `“${before}” became “${after}”, by undoing “${step.undo.title}”`,
          });
        return;
      }
      case "redo":
        if (await runtime.history.redo()) this.undoable.push({ undo: null });
        return;
      case "open": {
        const id = this.pick(act.page);
        if (id) await this.openPage(app, id);
        return;
      }
      case "type": {
        const id = this.pick(act.page);
        if (id) await this.type(app, id, act.at, act.onNewLine);
        return;
      }
      case "erase": {
        const mine = this.typed.filter(({ gone, page }) => gone === null && app.pages.has(page));
        const typed = mine[Math.floor(act.which * mine.length)];
        const page = typed && (await app.pages.get(typed.page));
        if (typed && page?.isEditable() && page.remove(typed.text)) typed.gone = "erased";
        return;
      }
      case "close": {
        const open = [...app.pages.keys()];
        const id = open[Math.floor(act.page * open.length)];
        if (id) void this.closePage(app, id);
        return;
      }
      case "background":
        for (const page of app.pages.values()) await (await page).flush();
        await collab!.flush();
        return;
      case "foreground":
        collab!.wake();
        await sync.flush().catch(() => {});
        return;
    }
  }

  private openPage(app: App, id: string): Promise<OpenPage> {
    let page = app.pages.get(id);
    if (!page) {
      const { store, user } = app.parts!;
      const collab = app.parts!.collab!;
      page =
        this.editor === "phone"
          ? openOnPhone(this.world, {
              documentId: id,
              collab,
              store,
              user: { name: user.name, color: colourFor(user.id) },
            })
          : openOnWeb(collab, id, this.editor);
      app.pages.set(id, page);
    }
    return page;
  }

  private async type(app: App, id: string, at: number, onNewLine: boolean) {
    const opened = this.openPage(app, id);
    const page = await opened;
    // As the apps: nobody writes on a page whose text may only not have come yet.
    if (!page.hasBody()) {
      const [access] = this.file(this.user).read(
        "SELECT a.level FROM documents d JOIN access_scope_members a ON a.scope_id = d.scope_id WHERE d.id = ?",
        id,
      );
      if (access || this.editor === "phone") {
        await Promise.race([page.body, this.world.wait(2000)]);
        if (!page.hasBody()) return;
      }
    }
    if (app.pages.get(id) !== opened || !page.isEditable()) return;
    const typed: Typed = {
      text: this.words(),
      page: id,
      user: this.user,
      at: null,
      run: app.process.name,
      gone: null,
    };
    this.typed.push(typed);
    page.type(typed.text, at, onNewLine, () => (typed.at = this.world.now));
  }

  private async closePage(app: App, id: string): Promise<void> {
    const page = app.pages.get(id);
    app.pages.delete(id);
    await (await page)?.close();
  }
  private async closePages(app: App): Promise<void> {
    await Promise.all([...app.pages.keys()].map((id) => this.closePage(app, id)));
  }
}
