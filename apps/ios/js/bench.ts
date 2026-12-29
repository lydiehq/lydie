// For the measurements (Sources/LydieApp/Harness): what the app has, and calls that seed, wait and count.
import { LYDIE_VERSION, operations } from "@lydie/contract";
import type { Operations } from "@lydie/contract";
import { createPage, renamePage } from "@lydie/host";
import { coreHandlers, createRuntime, uuid } from "@lydie/runtime";
import type { Runtime } from "@lydie/runtime";
import { queries } from "@lydie/store";
import type { Store } from "@lydie/store";
import { createHostedBackendParts, createSession } from "@lydie/sync";
import type { Collab, HostedParts } from "@lydie/sync";

import { markKnown } from "../../../packages/host/test/known-page.ts";
import { seedWorkspace } from "../../../scripts/seed/seed.ts";
import { addCalls } from "./calls.ts";
import { ask, host, shared } from "./host.ts";
import { here as theApp, openedCore, phoneCalls } from "./phone/calls.ts";
import { files } from "./phone/native.ts";
import { openStore } from "./store.ts";

// A page with each kind of text there is.
const PICTURED = `Great way to explore the sights and culture of the country, from the bustling streets of **Paris** to the *stunning* countryside of Provence, with \`inline code\` and a ==highlighted== word in it.

A second paragraph, which has a [link](https://lydie.co) and goes on for more than one line of the phone.

## Before we leave

- Book the hotel near the station, since the first train goes at six in the morning
- Passports
  - And the copies of them
- [ ] Ask about the garden
- [x] Rent a car

> The world is a book, and those who do not travel read only one page of it.

| Day | Activity |
| --- | --- |
| 1 | Arrive in Paris and explore the city |
| 2 | Montmartre |

### Notes

> [!note] Good to know
> Shops close early on Sundays, and many of the museums are closed on Mondays.

1. First
2. Second

\`\`\`js
const days = 12;
console.log(days / 2);
\`\`\`

The last line.
`;

// Home's first level, as `LEVEL_FIRST` of the phone's page tree.
const HOME = 30;

type Open = {
  store: Store;
  runtime: Runtime<Operations>;
  workspaceId: string;
  hosted: HostedParts<Runtime<Operations>> | null;
};
let open: Open | null = null;
let exported: { filename: string; bytes: number; head: number[] } | null = null;
const here = () => {
  if (!open) throw new Error("No workspace is open");
  return open;
};

const registry = Object.fromEntries(
  Object.entries(operations).filter(([id]) => id in coreHandlers),
) as unknown as Operations;

const secrets = {
  get: (key: string) => ask<string | null>((call) => host.secret(call, "get", key, null)),
  set: (key: string, value: string) => ask<void>((call) => host.secret(call, "set", key, value)),
  delete: (key: string) => ask<void>((call) => host.secret(call, "delete", key, null)),
};

let watching: { close(): Promise<void> } | null = null;

const timed = async (run: () => Promise<unknown>) => {
  const start = performance.now();
  await run();
  return performance.now() - start;
};

async function sent(store: Store) {
  const deadline = Date.now() + 240_000;
  while (!(await store.oplog.isEmpty())) {
    if (Date.now() > deadline) throw new Error("Not everything was sent");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

addCalls(phoneCalls);
addCalls({
  ping: async (value: unknown) => value,
  // Which globals had to be supplied here.
  supplied: async () => shared.supplied,

  async openLocal({ path }: { path: string }) {
    const store = await openStore(path, "local");
    const runtime = createRuntime<Operations>({
      ...store.ports,
      registry,
      actor: { type: "user", id: "local" },
      exports: {
        // Counted, not kept: what matters here is that it can be read to its end.
        async save({ filename, data }) {
          let bytes = 0;
          let head: number[] = [];
          for await (const chunk of data as unknown as AsyncIterable<Uint8Array>) {
            if (head.length < 4) head = [...head, ...chunk.slice(0, 4)].slice(0, 4);
            bytes += chunk.length;
          }
          exported = { filename, bytes, head };
          return { url: null, expiresAt: null };
        },
      },
    });
    const known = await store.meta.get("workspace");
    const workspaceId = known ?? uuid();
    if (!known) await store.meta.set("workspace", workspaceId);
    open = { store, runtime, workspaceId, hosted: null };
    return { workspaceId };
  },

  async openHosted(options: {
    baseUrl: string;
    email: string;
    password: string;
    workspace: string;
    path: string;
  }) {
    const session = createSession({
      baseUrl: options.baseUrl,
      version: LYDIE_VERSION,
      secrets,
    });
    await session.restore();
    if (session.state.get().status !== "signed-in") {
      await session.signIn({
        email: options.email,
        password: options.password,
      });
    }
    const workspace =
      (await session.workspaces()).findLast((w) => w.name === options.workspace) ??
      (await session.createWorkspace({ name: options.workspace }));
    const parts = await createHostedBackendParts({
      scope: { kind: "hosted", workspaceId: workspace.id },
      baseUrl: options.baseUrl,
      version: LYDIE_VERSION,
      session,
      secrets,
      openStore: ({ mode }) => openStore(options.path, mode),
      yjs: (_user, store) => store.yjs,
      createRuntime: ({ store, actor, versions }) =>
        createRuntime<Operations>({
          ...store.ports,
          registry,
          actor,
          versions,
        }),
    });
    open = {
      store: parts.store,
      runtime: parts.runtime,
      workspaceId: workspace.id,
      hosted: parts,
    };
    parts.status.subscribe((status) => host.emit("status", JSON.stringify(status)));
    return { workspaceId: workspace.id };
  },
  async startSync() {
    await here().hosted!.start();
  },
  async status() {
    return here().hosted?.status.get() ?? null;
  },
  // The text of a hosted page through the collaboration pool: how many bytes came, in how long.
  async openBody({ id }: { id: string }) {
    const collab: Collab = here().hosted!.collab!;
    const doc = collab.open(id);
    let bytes = 0;
    doc.ydoc.on("update", (update: Uint8Array) => (bytes += update.length));
    const ms = await timed(() => doc.whenSynced(10_000));
    const text = doc.ydoc.getXmlFragment("default").toString();
    doc.release();
    return { bytes, ms, text: text.slice(0, 200) };
  },

  // The key the phone's local workspace keeps its id under (@lydie/host, local-workspace.ts).
  async nameWorkspace() {
    const { store, workspaceId } = here();
    await store.meta.set("workspace_id", workspaceId);
  },
  // The same page of a hosted workspace, made by whoever asks for it first.
  async hostedPage({ email, password, title }: Record<"email" | "password" | "title", string>) {
    const { cloud, openWorkspace } = theApp();
    await cloud!.session.signIn({ email, password });
    const [workspace] = await cloud!.session.workspaces();
    await openWorkspace({ kind: "hosted", workspaceId: workspace!.id });
    const core = openedCore();
    const known = async () =>
      (await core.store.query(queries.children(core.workspaceId, null))).find(
        (page) => page.title === title,
      )?.id;
    // What is on the server comes first: a page made before that would be a second one.
    const until = Date.now() + 60_000;
    while (core.hosted!.status.get().awaitingFirstSync && Date.now() < until)
      await new Promise((resolve) => setTimeout(resolve, 50));
    const there = await known();
    if (there) return there;
    const { id, created } = createPage(core);
    await created;
    await renamePage(core, id, title);
    return id;
  },
  // The first workspace of the account that is signed in, with a page of this name.
  async firstHosted({ title }: { title: string }) {
    const { cloud, openWorkspace } = theApp();
    const [workspace] = await cloud!.session.workspaces();
    await openWorkspace({ kind: "hosted", workspaceId: workspace!.id });
    const core = openedCore();
    const { id, created } = createPage(core);
    await created;
    await renamePage(core, id, title);
    await markKnown(core, id);
    const { id: user } = cloud!.session.user()!;
    return { user, workspace: workspace!.id, name: workspace!.name, page: id };
  },
  // Two comments, one on what is in the page and one on what is not.
  async commentOn(input: { page: string; here: string; gone: string }) {
    const { runtime } = openedCore();
    const [here, gone] = await Promise.all(
      [input.here, input.gone].map((quote) =>
        runtime.execute("thread.create", {
          documentId: input.page,
          kind: "comment",
          body: `About ${quote}`,
          quote,
          exact: true,
        }),
      ),
    );
    return { here: here!.id, gone: gone!.id };
  },
  // A page with a text, in a collection with a property to write in.
  async pageToType() {
    const { runtime, workspaceId } = openedCore();
    const { database, views } = await runtime.execute("database.create", {
      workspaceId,
    });
    const property = await runtime.execute("database.addProperty", {
      databaseId: database.id,
      name: "Note",
      type: "text",
    });
    const { id } = await runtime.execute("doc.create", {
      workspaceId,
      parentId: database.id,
      title: "Typed",
      markdown: "First line\n",
    });
    return { page: id, property: property.id };
  },
  async readTyped({ page, property }: { page: string; property: string }) {
    const { store, runtime } = openedCore();
    const { document, body } = await runtime.execute("doc.get", { id: page });
    const [column] = (await store.query(queries.databaseProperties(document.parentId!))).filter(
      ({ id }) => id === property,
    );
    return {
      title: document.title,
      property: document.properties[column!.key] ?? null,
      markdown: body?.markdown ?? "",
    };
  },
  async writeElsewhere({ page, markdown }: { page: string; markdown: string }) {
    await openedCore().runtime.execute("doc.updateBody", { id: page, markdown });
    return null;
  },
  async readBody({ page }: { page: string }) {
    const { body } = await openedCore().runtime.execute("doc.get", {
      id: page,
    });
    return { markdown: body?.markdown ?? "" };
  },
  // `count` photos, each its own file: decoders stop at a JPEG's end, so one more byte there makes another.
  async photoPage({ photo, count }: { photo: string; count: number }) {
    const { runtime, workspaceId, images } = openedCore();
    const jpeg = new Uint8Array((await files.read(photo))!);
    const { id } = await runtime.execute("doc.create", {
      workspaceId,
      title: "Photos",
    });
    const shown: string[] = [];
    for (let number = 0; number < count; number++) {
      const data = new Uint8Array(jpeg.length + 1);
      data.set(jpeg);
      data[jpeg.length] = number;
      const name = `photo-${number}.jpg`;
      shown.push(
        await images!.add({
          documentId: id,
          name,
          contentType: "image/jpeg",
          data,
        }),
      );
    }
    await runtime.execute("doc.updateBody", {
      id,
      markdown: `${shown.join("\n\n")}\n`,
    });
    return id;
  },
  // As the queue of shared things does with a file.
  async touch({ root }: { root: string }) {
    const [there, moved] = [`${root}/capture/queue/new.json`, `${root}/capture/queue/.gone`];
    await files.write(there, new TextEncoder().encode("{}"));
    await files.excludeFromBackup([there]);
    await files.move(there, moved);
    const has = await files.exists(moved);
    await files.remove(moved);
    return has && !(await files.exists(moved));
  },
  // What the pictures are of (Harness/Pictures.swift): nothing in it depends on the day or the machine.
  async pictured({ view = "table" }: { view?: string } = {}) {
    const { store, runtime, workspaceId } = openedCore();
    const found = await store.query(queries.children(workspaceId, null));
    for (const { id } of found) await runtime.execute("doc.delete", { id });
    const create = (title: string, icon: string | null, markdown = "", parentId?: string) =>
      runtime.execute("doc.create", {
        workspaceId,
        title,
        markdown,
        ...(icon ? { properties: { icon } } : {}),
        ...(parentId ? { parentId } : {}),
      });
    const { database, views } = await runtime.execute("database.create", {
      workspaceId,
      title: "Books",
    });
    for (const property of [
      {
        name: "Status",
        type: "select",
        config: {
          options: [
            { name: "To read", color: "gray" },
            { name: "Done", color: "green" },
          ],
        },
      },
      { name: "Pages", type: "number" },
    ])
      await runtime.execute("database.addProperty", {
        databaseId: database.id,
        ...property,
      } as never);
    if (view === "board")
      await runtime.execute("database.updateView", { id: views[0]!.id, type: "board" } as never);
    await runtime.execute("doc.setProperties", {
      id: database.id,
      set: { icon: "mingcute:book-2:blue" },
    } as never);
    const books: [string, string, number][] = [
      ["The Design of Everyday Things", "Done", 368],
      ["Thinking in Systems", "To read", 240],
      ["A Pattern Language", "Done", 1171],
    ];
    await runtime.execute("database.writeRows", {
      databaseId: database.id,
      rows: books.map(([title, status, pages]) => ({
        title,
        values: { Status: status, Pages: pages },
      })),
    } as never);
    const { id: page } = await create("Trip to France", "doodle:star:orange", PICTURED);
    await create("Packing", "mingcute:suitcase:brown", "Socks\n");
    const { id: home } = await create("House", "🏡");
    const { id: long } = await create(
      "Open source Mac apps and their GitHub growth: playbook",
      null,
      PICTURED,
      home,
    );
    await create("Paint", null, "", home);
    return { page, long, collection: database.id };
  },
  // The page the editor's tests write on, made once in each folder.
  async onePage() {
    const { store, runtime, workspaceId } = openedCore();
    const top = await store.query(queries.children(workspaceId, null));
    const known = top.find(({ title }) => title === "Trip");
    if (known) return known.id;
    await runtime.execute("doc.create", {
      workspaceId,
      title: "Packing",
      markdown: "Socks\n",
    });
    const { id } = await runtime.execute("doc.create", {
      workspaceId,
      title: "Trip",
      markdown: "First line\n\nSee [[Packing]]\n\nLast line\n",
    });
    return id;
  },
  async execute({ operation, input }: { operation: string; input: unknown }) {
    return here().runtime.execute(operation as "doc.create", input as never);
  },

  // The top level of the workspace, live: a snapshot now, and one each time it changes.
  async watchHome() {
    await watching?.close();
    const { store, workspaceId } = here();
    const live = store.live(queries.firstChildren(workspaceId, null, { limit: HOME }));
    watching = live;
    live.subscribe(() =>
      host.emit(
        "home",
        JSON.stringify(
          live.state.data.map(({ id, title, childCount }) => ({
            id,
            title,
            childCount,
          })),
        ),
      ),
    );
  },

  async exportAll() {
    const { runtime, workspaceId } = here();
    exported = null;
    await runtime.execute("workspace.export", { workspaceId });
    return exported;
  },
  async decoding() {
    const cut = new TextEncoder().encode("é");
    const refuses = (run: () => unknown) => {
      try {
        run();
        return false;
      } catch (error) {
        return error instanceof TypeError;
      }
    };
    const strict = new TextDecoder("utf-8", { fatal: true });
    return {
      refusesBytes: refuses(() => strict.decode(new Uint8Array([0x61, 0xff]))),
      refusesCut: refuses(() => strict.decode(cut.slice(0, 1))),
      joinsCut:
        strict.decode(cut.slice(0, 1), { stream: true }) + strict.decode(cut.slice(1)) === "é",
      lenient: new TextDecoder().decode(new Uint8Array([0x61, 0xff])) === "a\ufffd",
      mark: new TextDecoder().decode(new Uint8Array([0xef, 0xbb, 0xbf, 0x61])) === "a",
      keepsMark:
        new TextDecoder("utf-8", { ignoreBOM: true }).decode(
          new Uint8Array([0xef, 0xbb, 0xbf, 0x61]),
        ) === "\ufeffa",
    };
  },
  // As a later version of the app would leave the file.
  async setSchemaVersion({ version }: { version: number }) {
    await here().store.db.execute("UPDATE lydie_meta SET value = ? WHERE key = 'schema_version'", [
      String(version),
    ]);
  },

  async seed(sizes: { notes: number; dbRows: number }) {
    const { store, workspaceId } = here();
    const made = await seedWorkspace(store, {
      workspaceId,
      projectRows: 200,
      blocks: 100,
      ...sizes,
    });
    return { databaseId: made.databaseId, views: made.views, ms: made.ms };
  },

  // Pages in the workspace the app itself has open.
  async seedOpen(sizes: { notes: number; dbRows: number }) {
    const { store, workspaceId } = openedCore();
    const made = await seedWorkspace(store, {
      workspaceId,
      projectRows: 200,
      blocks: 100,
      ...sizes,
    });
    return { databaseId: made.databaseId, views: made.views };
  },

  async listHome({ parentId = null }: { parentId?: string | null }) {
    const { store, workspaceId } = here();
    return (await store.query(queries.firstChildren(workspaceId, parentId, { limit: HOME })))
      .length;
  },
  // In windows of at most a thousand, which is the most a view gives at once.
  async viewRows({ databaseId, limit }: { databaseId: string; limit: number }) {
    let rows = 0;
    while (rows < limit) {
      const window = { offset: rows, limit: Math.min(1000, limit - rows) };
      const result = await here().store.queryView({ databaseId, window });
      if (result.rows.length === 0) break;
      rows += result.rows.length;
    }
    return { rows };
  },

  // Each its own transaction, as when a person makes them, or all in one.
  async createPages({ count, together }: { count: number; together: boolean }) {
    const { runtime, workspaceId } = here();
    if (!together) {
      for (let i = 0; i < count; i++) {
        await runtime.execute("doc.create", {
          workspaceId,
          title: `Made ${i}`,
        });
      }
      return;
    }
    await runtime.transaction("Make pages", async (ops) => {
      for (let i = 0; i < count; i++) await ops.doc.create({ workspaceId, title: `Together ${i}` });
    });
  },
  // A statement that keeps SQLite busy for a while, for what else goes on meanwhile.
  async slowQuery({ steps }: { steps: number }) {
    await here().store.db.getAll(
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) SELECT sum(i % 7) AS s FROM n",
      [steps],
    );
  },
  // Work that holds the core's own thread, as reading a long page does.
  async spin({ ms }: { ms: number }) {
    const end = performance.now() + ms;
    let n = 0;
    while (performance.now() < end) n++;
    return n;
  },
  // A page of the person's own, sent to the server by the core's own queue.
  async uploadOne() {
    const { runtime, workspaceId, store } = here();
    const made = await runtime.execute("doc.create", {
      workspaceId,
      title: "Core proof",
      teamspaceId: null,
      markdown: "Written by the core under Swift\n",
    });
    await sent(store);
    return { id: made.id };
  },
  async uploadAll() {
    await sent(here().store);
  },
  async count() {
    const row = await here().store.db.get<{ n: number }>("SELECT count(*) AS n FROM documents");
    return row.n;
  },
  async close() {
    await watching?.close();
    watching = null;
    const was = open;
    open = null;
    await (was?.hosted ?? was?.store)?.close();
  },
});
