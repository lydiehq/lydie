// A phone for the tests: a keychain and a folder of databases that outlive each launch, and a
// network that can be cut.
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { getLydieSchema } from "@lydie/editor/schema";
import type { Intent, Snapshot, Update } from "@lydie/plume";
import { ReferenceView } from "@lydie/plume/testing";
import { openNodeStore } from "@lydie/store/node";
import { createScopePreference, hostedDatabaseName } from "@lydie/sync";
import { ySyncPlugin } from "@tiptap/y-tiptap";
import { EditorState } from "prosemirror-state";
import type { PluginView, Transaction } from "prosemirror-state";
import type * as Y from "yjs";

import type { AttachedView, HostedBody } from "./hosted-body";
import { createHostedEngine } from "./hosted-engine";
import type { AccountFiles } from "./hosted-photos";
import type { Replica, ReplicaAnswer } from "./hosted-replica";
import { openHostedWorkspace } from "./hosted-workspace";
import type { AccountCopies, HostedWorkspace } from "./hosted-workspace";
import { createMobileSession, createSecrets } from "./session";

export function createPhone(
  baseUrl: string,
  before?: { dir: string; keychain: Map<string, string> },
) {
  const dir = mkdtempSync(join(tmpdir(), "lydie-phone-"));
  const keychain = new Map(before?.keychain);
  const kv = createSecrets({
    getItemAsync: async (key) => keychain.get(key) ?? null,
    setItemAsync: async (key, value) => void keychain.set(key, value),
    deleteItemAsync: async (key) => void keychain.delete(key),
  });
  const open = new Set<HostedWorkspace>();
  const network = createNetwork();
  // PowerSync's Node driver syncs one database of a name at a time, and these share a process.
  const path = (name: string) => join(dir, `${basename(dir)}-${name}`);
  if (before) {
    for (const suffix of ["", "-wal"]) {
      for (const found of new Bun.Glob(`*.sqlite${suffix}`).scanSync(before.dir)) {
        cpSync(join(before.dir, found), path(found.slice(basename(before.dir).length + 1)));
      }
    }
  }
  const copies: AccountCopies = {
    list: async () =>
      [...new Bun.Glob("*.sqlite").scanSync(dir)].map(
        (name) => /lydie-hosted-(.+)\.sqlite$/.exec(name)![1]!,
      ),
    exists: async (userId) => existsSync(path(hostedDatabaseName(userId))),
    open: (userId) => openNodeStore({ path: path(hostedDatabaseName(userId)), mode: "synced" }),
    async remove(userId) {
      for (const suffix of ["", "-wal", "-shm"]) {
        rmSync(path(hostedDatabaseName(userId)) + suffix, { force: true });
      }
    },
  };
  const phone = {
    get online() {
      return network.online;
    },
    set online(online: boolean) {
      network.setOnline(online);
    },
    network,
    dir,
    keychain,
    kv,
    copies,
    scopes: createScopePreference(kv),
    // A new process: only the keychain and the databases are left of the one before.
    launch: () =>
      createMobileSession({
        baseUrl,
        secrets: kv,
        fetch: (input, init) =>
          phone.online ? fetch(input, init) : Promise.reject(new TypeError("Network down")),
        version: "0.1.0",
        system: "iPhone",
      }),
    async openWorkspace(
      session: ReturnType<typeof createMobileSession>,
      workspaceId: string,
      files?: AccountFiles,
    ) {
      const hosted = await openHostedWorkspace({
        session,
        workspaceId,
        openStore: ({ dbFilename, mode }) => openNodeStore({ path: path(dbFilename), mode }),
        webSocket: network.WebSocket,
        ...(files ? { files } : {}),
      });
      open.add(hosted);
      return hosted;
    },
    // The system ends the app: nothing is closed or sent any more, and the phone that is started
    // again has what was on the disk.
    kill() {
      phone.online = false;
      return createPhone(baseUrl, { dir, keychain });
    },
    async dispose() {
      for (const hosted of open) await hosted.close().catch(() => {});
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return phone;
}

export type Phone = ReturnType<typeof createPhone>;

// The network of one phone, for its collaboration socket: slow, cut, or gone without a word as after
// the app was suspended.
function createNetwork() {
  const sockets = new Set<PhoneSocket>();
  const network = {
    online: true,
    // Resolves before a message from the server is let through.
    hold: Promise.resolve() as Promise<unknown>,
    setOnline(online: boolean) {
      network.online = online;
      if (!online) for (const socket of [...sockets]) socket.close();
    },
    // Every socket open now stays open by its own account and carries nothing more.
    suspend() {
      for (const socket of sockets) socket.silent = true;
    },
  };
  class PhoneSocket extends WebSocket {
    silent = false;
    constructor(url: string) {
      super(network.online ? url : "ws://127.0.0.1:9");
      sockets.add(this);
      super.addEventListener("close", () => sockets.delete(this));
    }
    override send(data: Parameters<WebSocket["send"]>[0]) {
      if (!this.silent) super.send(data);
    }
    override addEventListener(type: string, listener: unknown) {
      super.addEventListener(type, (event: Event) => {
        if (this.silent) return;
        const deliver = () => (listener as (event: Event) => void)(event);
        if (type === "message") void network.hold.then(deliver);
        else deliver();
      });
    }
  }
  return Object.assign(network, { WebSocket: PhoneSocket });
}

type EngineAnswer = ReplicaAnswer & Partial<Update>;

// The native view's side: the real engine and Plume's reference view, reached as the app reaches a
// native module: every call answers later, and what the person does comes as an event.
export class NativeView implements Replica {
  readonly engine = createHostedEngine();
  id = 0;
  view: ReferenceView | null = null;
  attached: AttachedView | null = null;
  // Calls as they were made, and how many were under way at once.
  readonly calls: string[] = [];
  overlapped = false;
  // A call is answered after this.
  hold: Promise<unknown> = Promise.resolve();
  // Events sent while false never arrive, as from a view that is being removed.
  delivers = true;
  private busy = false;
  private listener: (update: Update) => void = () => {};

  bind(body: HostedBody): this {
    this.attached = body.attach(this);
    return this;
  }

  open(config: Parameters<Replica["open"]>[0]) {
    return this.call("open", () => {
      const json = this.engine.openYjs(JSON.stringify({ mac: true, focused: true, ...config }));
      const opened = JSON.parse(json) as Snapshot & ReplicaAnswer & { id: number };
      this.id = opened.id;
      const session = {
        snapshot: () => opened,
        subscribe: (listener: (update: Update) => void) => {
          this.listener = listener;
          return () => {};
        },
        dispatch: (intent: Intent) => {
          const answer = JSON.parse(this.engine.dispatch(this.id, JSON.stringify(intent)));
          if (this.delivers) this.attached?.received(answer as ReplicaAnswer);
          return answer as Update;
        },
      };
      this.view = new ReferenceView(
        session as unknown as ConstructorParameters<typeof ReferenceView>[0],
      );
      return opened;
    });
  }
  applyUpdates = (updates: string[]) =>
    this.call("applyUpdates", () =>
      this.shown(this.engine.applyUpdates(this.id, JSON.stringify(updates))),
    );
  applyAwareness = (update: string) =>
    this.call("applyAwareness", () => this.shown(this.engine.applyAwareness(this.id, update)));
  tick = () => this.call("tick", () => this.shown(this.engine.tick(this.id)));
  stateVector = () => this.call("stateVector", () => this.engine.stateVector(this.id));
  state = (vector: string) => this.call("state", () => this.engine.state(this.id, vector));
  close = () => this.call("close", () => JSON.parse(this.engine.close(this.id)) as ReplicaAnswer);

  get texts(): string[] {
    return this.view?.blocks.map((block) => block.text).filter(Boolean) ?? [];
  }

  // Types at the end of the block with this text ("": the first empty one).
  type(block: string, text: string) {
    const view = this.view!;
    const at = view.blocks.find((shown) => shown.text === block);
    if (!at) throw new Error(`No block "${block}" in ${JSON.stringify(this.texts)}`);
    const point = { block: at.key, offset: block.length };
    view.send({ type: "select", anchor: point, head: point });
    for (const char of text) view.type(char);
  }

  // The names whose caret this view draws.
  get carets(): string[] {
    const { decorations } = JSON.parse(this.engine.snapshot(this.id)) as {
      decorations?: unknown;
    };
    return [
      ...new Set(
        [...JSON.stringify(decorations ?? this.view?.blocks).matchAll(/"name":"([^"]+)"/g)].map(
          (match) => match[1]!,
        ),
      ),
    ];
  }

  private shown(json: string): ReplicaAnswer {
    const answer = JSON.parse(json) as EngineAnswer;
    this.listener(answer as Update);
    return answer;
  }

  private async call<T>(name: string, run: () => T): Promise<T> {
    this.calls.push(name);
    if (this.busy) this.overlapped = true;
    this.busy = true;
    await new Promise((resolve) => setTimeout(resolve, 0));
    await this.hold;
    this.busy = false;
    return run();
  }
}

// The web app's editor on a page: its schema and y-tiptap's own sync plugin, without a DOM.
export class WebEditor {
  state: EditorState;
  readonly isDestroyed = false;
  private readonly views: PluginView[] = [];

  constructor(ydoc: Y.Doc) {
    this.state = EditorState.create({
      schema: getLydieSchema() as never,
      plugins: [ySyncPlugin(ydoc.getXmlFragment("default"))],
    });
    for (const plugin of this.state.plugins) {
      const view = plugin.spec.view?.(this as never);
      if (view) this.views.push(view);
    }
  }

  hasFocus = () => false;

  dispatch = (tr: Transaction) => {
    const previous = this.state;
    this.state = this.state.apply(tr);
    for (const view of this.views) view.update?.(this as never, previous);
  };

  get texts(): string[] {
    const texts: string[] = [];
    this.state.doc.descendants((node) => {
      if (node.isTextblock && node.textContent) texts.push(node.textContent);
    });
    return texts;
  }

  type(block: string, text: string) {
    let at = -1;
    this.state.doc.descendants((node, pos) => {
      if (at < 0 && node.isTextblock && node.textContent === block)
        at = pos + 1 + node.content.size;
    });
    if (at < 0) throw new Error(`No block "${block}" in ${JSON.stringify(this.texts)}`);
    this.dispatch(this.state.tr.insertText(text, at));
  }

  destroy() {
    for (const view of this.views) view.destroy?.();
  }
}

export async function until<T>(
  read: () => T | Promise<T>,
  what: string,
  timeoutMs = 30_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
