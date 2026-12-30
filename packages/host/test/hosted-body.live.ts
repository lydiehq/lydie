// A hosted page's text on the phone against a running hosted core: the phone's native view is the
// real engine (hosted-test-utils.ts), the web app is its schema with y-tiptap's sync. Skipped when
// no core is running; see hosted.live.ts.
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";

import { LYDIE_VERSION } from "@lydie/contract";
import { createCollab, createMemoryYjsPersistence, createSession } from "@lydie/sync";
import type { Collab, Session, WorkspaceSummary } from "@lydie/sync";
import type { HostedBody } from "@lydie/sync/pages";
import * as Y from "yjs";

import type { HostedWorkspace } from "../src/hosted-workspace.ts";
import { isLocalAddress } from "../src/session.ts";
import { createPhone, NativeView, WebEditor } from "./phone.ts";
import type { Phone } from "./phone.ts";
import { until } from "./until.ts";

const API = process.env.LYDIE_API_URL ?? "http://localhost:4100";
if (!isLocalAddress(API)) throw new Error(`${API} is not a local address`);
const MAYA = { email: "maya@example.com", password: "password1234" };

const up = await fetch(`${API}/health`, { signal: AbortSignal.timeout(2000) }).then(
  (response) => response.ok,
  () => false,
);
if (!up) throw new Error(`No hosted core at ${API}: start it first`);

const post = (path: string, body: unknown) =>
  fetch(`${API}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function signIn(account = MAYA): Promise<Session> {
  const kept = new Map<string, string>();
  const session = createSession({
    baseUrl: API,
    version: LYDIE_VERSION,
    secrets: {
      get: async (key) => kept.get(key) ?? null,
      set: async (key, value) => void kept.set(key, value),
      delete: async (key) => void kept.delete(key),
    },
  });
  await session.signIn(account);
  return session;
}

describe("the text of a hosted page", () => {
  // Maya, as the web app and the API see her pages.
  let maya: Session;
  let workspace: WorkspaceSummary;
  let id: string;
  const cleanups: (() => unknown)[] = [];

  beforeAll(async () => {
    await post("/dev/rate-limits/reset", {});
    maya = await signIn();
    const all = await maya.workspaces();
    workspace = all.findLast((found) => found.name === "Maya's studio")!;
  });
  beforeEach(async () => {
    await post("/dev/rate-limits/reset", {});
    id = await newPage("First\n\nSecond\n");
  });
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  async function newPage(markdown: string) {
    const page = await maya.api.post<{ id: string }>("/v1/documents", {
      workspaceId: workspace.id,
      parentId: null,
      title: "Phone test",
      markdown,
      teamspaceId: null,
    });
    cleanups.push(() => maya.api.request("DELETE", `/v1/documents/${page.id}`).catch(() => {}));
    return page.id;
  }
  const markdown = async (page = id) =>
    (
      await maya.api.get<{ body: { markdown: string } | null }>(
        `/v1/documents/${page}?includeBody=true`,
      )
    ).body?.markdown ?? "";
  const serverHas = (text: string) =>
    until(async () => (await markdown()) === text, `the server to have ${JSON.stringify(text)}`);

  async function client(page = id) {
    const collab: Collab = createCollab({
      api: maya.api,
      persistence: createMemoryYjsPersistence(),
      user: { name: "Web", color: "#e5484d" },
    });
    const doc = collab.open(page);
    await doc.whenSynced();
    cleanups.push(() => collab.close());
    return doc;
  }
  async function web(page = id) {
    const doc = await client(page);
    const editor = new WebEditor(doc.ydoc);
    cleanups.push(() => editor.destroy());
    return { doc, editor };
  }

  function newPhone(): Phone {
    const phone = createPhone(API);
    cleanups.push(() => phone.dispose());
    return phone;
  }
  async function openWorkspace(phone: Phone, account = MAYA) {
    const session = phone.launch();
    if ((await session.load()).status === "signed-out") await session.signIn(account);
    const hosted = await phone.openWorkspace(session, workspace.id);
    await hosted.start();
    return { session, hosted };
  }
  const kind = (body: HostedBody) => body.status.get().kind;
  const sync = (body: HostedBody) => {
    const status = body.status.get();
    return "sync" in status ? status.sync : null;
  };
  // The page on the phone with its text shown and the server caught up.
  async function show(hosted: HostedWorkspace, page = id) {
    const body = hosted.openBody(page);
    await until(() => sync(body) === "synced", "the page on the phone");
    const view = new NativeView().bind(body);
    await until(() => view.view, "the native view");
    return { body, view };
  }
  async function phoneOnPage(page = id) {
    const phone = newPhone();
    const { hosted, session } = await openWorkspace(phone);
    return { phone, session, hosted, ...(await show(hosted, page)) };
  }

  test("typing on the phone and on the web meet, and the server has both as Markdown", async () => {
    const { editor } = await web();
    const { view } = await phoneOnPage();
    expect(view.texts).toEqual(["First", "Second"]);
    view.type("First", " from the phone");
    editor.type("Second", " from the web");
    const both = ["First from the phone", "Second from the web"];
    await until(() => JSON.stringify(view.texts) === JSON.stringify(both), "both on the phone");
    await until(() => JSON.stringify(editor.texts) === JSON.stringify(both), "both on the web");
    // In the same paragraph at once.
    view.type(both[0]!, " A");
    editor.type(both[0]!, " B");
    await until(
      () => view.texts[0] === editor.texts[0] && view.texts[0]!.length === 24,
      "one text",
    );
    await serverHas(`${view.texts.join("\n\n")}\n`);
    // An agent's edit, through the API.
    await maya.api.request("PATCH", `/v1/documents/${id}/body`, {
      body: { edits: [{ type: "replace", oldStr: "Second", newStr: "Third" }] },
    });
    await until(() => view.texts[1] === "Third from the web", "the API's change on the phone");
  });

  test("while the first sync is slow the page is not shown as empty, and nothing is written to it", async () => {
    const phone = newPhone();
    let release = () => {};
    phone.network.hold = new Promise<void>((resolve) => (release = resolve));
    const { hosted } = await openWorkspace(phone);
    const before = await markdown();
    const body = hosted.openBody(id);
    const seen = new Set<string>();
    body.status.subscribe((status) => seen.add(status.kind));
    // Long enough for the socket to be open and everything but the server's answers to be done.
    await until(() => hosted.status.get().state === "synced", "the workspace's own sync");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(kind(body)).toBe("loading");
    expect(() => new NativeView().bind(body)).toThrow("cannot be opened now (loading)");
    release();
    await until(() => sync(body) === "synced", "the page");
    expect([...seen]).toEqual(["ready"]);
    const view = new NativeView().bind(body);
    await until(() => view.view, "the native view");
    expect(view.texts).toEqual(["First", "Second"]);
    expect(await markdown()).toBe(before);
  });

  test("a page with a copy here shows and is edited before the server has answered, and both sides' text stays", async () => {
    const phone = newPhone();
    const { hosted } = await openWorkspace(phone);
    const first = await show(hosted);
    await first.body.close();
    await until(() => !hosted.isHeld(id), "the page to be let go of");
    const { editor } = await web();
    editor.type("Second", " from the web");
    await serverHas("First\n\nSecond from the web\n");

    let release = () => {};
    phone.network.hold = new Promise<void>((resolve) => (release = resolve));
    const body = hosted.openBody(id);
    await until(() => kind(body) === "ready", "the copy", 1_000);
    expect(sync(body)).not.toBe("synced");
    const view = new NativeView().bind(body);
    await until(() => view.view, "the native view", 1_000);
    expect(view.texts).toEqual(["First", "Second"]);
    view.type("First", " on the phone");
    release();
    await serverHas("First on the phone\n\nSecond from the web\n");
    await until(() => view.texts[1] === "Second from the web", "the web's text");
  });

  test("a page is there offline though nobody opened it, and fetching it shows nobody on it", async () => {
    const phone = newPhone();
    const { doc } = await web();
    const people = new Set<number>();
    doc.awareness.on("change", () => {
      for (const client of doc.awareness.getStates().keys()) people.add(client);
    });
    // The most recently edited page: the workspace fetches it by itself.
    const { hosted } = await openWorkspace(phone);
    await until(async () => (await hosted.store.yjs.stored()).includes(id), "the copy");
    await until(() => !hosted.isHeld(id), "the page to be let go of");
    phone.online = false;
    const body = hosted.openBody(id);
    await until(() => kind(body) === "ready", "the page");
    expect(body.text()).toContain("Second");
    people.delete(doc.awareness.clientID);
    expect([...people]).toEqual([]);
  });

  test("a page never opened here says so offline, and shows once there is a connection", async () => {
    const phone = newPhone();
    // Or the workspace would have fetched the page by itself.
    phone.network.hold = new Promise(() => {});
    const { hosted } = await openWorkspace(phone);
    await until(() => hosted.status.get().state === "synced", "the pages");
    phone.online = false;
    phone.network.hold = Promise.resolve();
    const body = hosted.openBody(id);
    await until(() => kind(body) === "offline", "the offline status");
    expect(() => new NativeView().bind(body)).toThrow("cannot be opened now (offline)");
    phone.online = true;
    hosted.resume();
    await until(() => kind(body) === "ready", "the page");
  });

  test("what is typed offline is stored, survives the app being killed, and is sent without opening the page", async () => {
    const { editor } = await web();
    const { phone, hosted, view, body } = await phoneOnPage();
    phone.online = false;
    await until(() => sync(body) === "offline", "the offline status");
    view.type("First", " offline");
    editor.type("Second", " meanwhile");
    await hosted.pause();
    const restarted = phone.kill();
    cleanups.push(() => restarted.dispose());
    await openWorkspace(restarted);
    await serverHas("First offline\n\nSecond meanwhile\n");
    expect(editor.texts).toEqual(["First offline", "Second meanwhile"]);
  });

  test("killing the phone loses only what the native view had not handed over", async () => {
    const { phone, view } = await phoneOnPage();
    view.type("First", " handed over");
    // The view is gone before its events for these are.
    view.delivers = false;
    view.type("First handed over", " and not");
    await serverHas("First handed over\n\nSecond\n");
    const restarted = phone.kill();
    cleanups.push(() => restarted.dispose());
    const { hosted } = await openWorkspace(restarted);
    const again = await show(hosted);
    expect(again.view.texts).toEqual(["First handed over", "Second"]);
  });

  test("something this version does not know turns the phone read-only and stays on the server", async () => {
    // A newer web app: today's would delete what it does not know itself.
    const doc = await client();
    const { view, body } = await phoneOnPage();
    const fragment = doc.ydoc.getXmlFragment("default");
    view.type("First", " typed");
    await until(() => fragment.toString().includes("First typed"), "the phone's text on the web");
    const unknown = new Y.XmlElement("hologram");
    unknown.setAttribute("depth", "3");
    fragment.insert(1, [unknown]);
    await until(() => kind(body) === "read-only", "the read-only status");
    expect(body.status.get()).toMatchObject({
      reason: "unsupported",
      detail: 'the schema has no node "hologram"',
    });
    view.type("Second", " refused");
    await body.flush();
    await body.close();
    await doc.whenSynced();
    const names = () => fragment.toArray().map((child) => (child as Y.XmlElement).nodeName);
    expect(names()).toContain("hologram");
    expect((fragment.get(1) as Y.XmlElement).getAttribute("depth")).toBe("3");
    expect(fragment.toString()).not.toContain("refused");
  });

  test("two phones and the web edit together, and each person is there once", async () => {
    const { editor, doc } = await web();
    const [one, two] = [await phoneOnPage(), await phoneOnPage()];
    one.view.type("First", " one");
    two.view.type("Second", " two");
    const both = JSON.stringify(["First one", "Second two"]);
    for (const [name, texts] of [
      ["the first phone", () => one.view.texts],
      ["the second phone", () => two.view.texts],
      ["the web", () => editor.texts],
    ] as const) {
      await until(() => JSON.stringify(texts()) === both, name);
    }
    const others = () =>
      [...doc.awareness.getStates()]
        .filter(([client]) => client !== doc.awareness.clientID)
        .map(([, state]) => state as { user?: { name: string }; cursor?: unknown });
    await until(() => others().length === 2 && others().every((state) => state.cursor), "carets");
    expect(others().map((state) => state.user?.name)).toEqual(["Maya Lindqvist", "Maya Lindqvist"]);

    await one.body.close();
    await until(() => others().length === 1, "the first phone's leaving");
  });

  test("back from the background over a dead socket, both sides' changes arrive and the caret returns", async () => {
    const { editor, doc } = await web();
    const { phone, hosted, view } = await phoneOnPage();
    const states = () => doc.awareness.getStates().size;
    await until(() => states() === 2, "the phone's presence");
    await hosted.pause();
    phone.network.suspend();
    view.type("First", " asleep");
    editor.type("Second", " awake");
    await doc.whenSynced();
    expect(view.texts).toEqual(["First asleep", "Second"]);
    hosted.resume();
    await until(() => view.texts[1] === "Second awake", "the web's change on the phone");
    await until(() => editor.texts[0] === "First asleep", "the phone's change on the web");
    // The dead connection's state ends by itself; the live one's says who is here now.
    await until(
      () => [...doc.awareness.getStates().values()].some((state) => state.user?.name !== "Web"),
      "the phone's presence again",
    );
  });

  test("a session that ends keeps what is typed until the next sign-in, on the same open page", async () => {
    const { session, view, body, hosted } = await phoneOnPage();
    // A page fetched in the background would hear of the end first, while this one still sends.
    await hosted.pause();
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    await fetch(`${API}/auth/sign-out`, {
      method: "POST",
      headers: { authorization: `Bearer ${session.token()}`, origin: "lydie://" },
    });
    await until(() => sync(body) === "auth-expired", "the end of the session", 60_000);
    view.type("First", " signed out");
    await body.flush();
    expect(await markdown()).toBe("First\n\nSecond\n");
    await session.signIn(MAYA);
    await serverHas("First signed out\n\nSecond\n");
  }, 90_000);

  test("a page moved to the trash is read-only, and one deleted for good is gone from the phone", async () => {
    const { hosted, view, body } = await phoneOnPage();
    view.type("First", " kept");
    await serverHas("First kept\n\nSecond\n");
    await maya.api.request("DELETE", `/v1/documents/${id}`);
    await until(() => kind(body) === "read-only", "the trash");
    expect(body.status.get()).toMatchObject({ reason: "trash" });
    await maya.api.post(`/v1/documents/${id}/purge`, {});
    await until(() => kind(body) === "gone", "the deletion");
    await until(async () => (await hosted.store.yjs.load(id)).length === 0, "no copy left");
  });

  test("what was written offline on a page that was deleted meanwhile is kept, and offered as text", async () => {
    const { phone, hosted, view, body } = await phoneOnPage();
    phone.online = false;
    await until(() => sync(body) === "offline", "the offline status");
    view.type("First", " and my thoughts");
    await body.flush();
    await maya.api.request("DELETE", `/v1/documents/${id}`);
    await maya.api.post(`/v1/documents/${id}/purge`, {});
    let told = 0;
    hosted.onKept(() => told++);
    phone.online = true;
    hosted.resume();
    await until(() => kind(body) === "gone", "the deletion");
    expect(body.status.get()).toMatchObject({ unsent: true });
    expect(told).toBe(1);
    await body.close();
    const kept = [{ documentId: id, text: "First and my thoughts\n\nSecond" }];
    await until(async () => (await hosted.keptTexts()).length === 1, "the kept text");
    expect(await hosted.keptTexts()).toEqual(kept);
    await hosted.discardText(id);
    expect(await hosted.keptTexts()).toEqual([]);
    expect(await hosted.store.yjs.stored()).not.toContain(id);
  });

  test("a guest whose access is lowered keeps reading; one whose access ends keeps no copy", async () => {
    const email = `guest-${Date.now().toString(36)}@test.lydie.dev`;
    const account = { email, password: "password1234" };
    await post("/dev/users", account);
    await maya.api.post(`/v1/documents/${id}/invite`, { documentId: id, email, level: "edit" });
    const outbox = await fetch(`${API}/dev/outbox?to=${encodeURIComponent(email)}`);
    const { messages } = (await outbox.json()) as { messages: { data: { token?: string } }[] };
    const token = messages.find(({ data }) => data.token)?.data.token;
    const guest = await signIn(account);
    await guest.api.post("/v1/invitations/accept", { token });

    const { hosted } = await openWorkspace(newPhone(), account);
    const { view, body } = await show(hosted);
    view.type("First", " by a guest");
    await serverHas("First by a guest\n\nSecond\n");
    const grant = (level: string) =>
      maya.api.post<{ id: string }>(`/v1/documents/${id}/grants`, {
        principalType: "user",
        principalId: guest.user()!.id,
        level,
      });
    const { id: grantId } = await grant("view");
    await until(() => kind(body) === "read-only", "reading only");
    expect(body.status.get()).toMatchObject({ reason: "access" });
    await until(() => view.calls.filter((call) => call === "open").length === 2, "the view again");
    expect(view.texts).toEqual(["First by a guest", "Second"]);

    await maya.api.request("DELETE", `/v1/documents/${id}/grants/${grantId}`);
    await until(() => kind(body) === "gone", "the end of the access");
    await until(async () => (await hosted.store.yjs.load(id)).length === 0, "no copy left");
    expect(await markdown()).toBe("First by a guest\n\nSecond\n");
  });

  test("every page of the demo workspace opens to be edited, and reading it changes nothing", async () => {
    const { hosted } = await openWorkspace(newPhone());
    const { entries } = await maya.api.get<{ entries: { id: string }[] }>(
      `/v1/workspaces/${workspace.id}/tree`,
    );
    const problems: unknown[] = [];
    for (const entry of entries) {
      const before = await markdown(entry.id);
      const { body, view } = await show(hosted, entry.id);
      await body.flush();
      if (kind(body) !== "ready") problems.push([entry.id, body.status.get()]);
      await body.close();
      if ((await markdown(entry.id)) !== before) problems.push([entry.id, "changed", view.texts]);
    }
    expect(entries.length).toBeGreaterThan(50);
    expect(problems).toEqual([]);
    expect(await hosted.store.yjs.dirty()).toEqual([]);
  });

  test("an image resolves to a URL that loads without a session, by name and by id", async () => {
    const phone = newPhone();
    const { hosted } = await openWorkspace(phone);
    // The name is this run's: a file of the same name elsewhere in the workspace would do too.
    const bytes = crypto.getRandomValues(new Uint8Array(64));
    const file = {
      workspaceId: workspace.id,
      documentId: id,
      contentType: "image/png",
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
    const { upload } = await maya.api.post<{
      upload: { url: string; method: string; headers: Record<string, string> };
    }>("/v1/attachments/uploads", file);
    await fetch(upload.url, { method: upload.method, headers: upload.headers, body: bytes });
    const attachment = await maya.api.post<{ id: string }>("/v1/attachments", {
      ...file,
      filename: `Harbour ${id}.png`,
    });
    const named = { documentId: id, src: `photos/harbour ${id}.PNG` };
    const load = async (src: string, fresh = false) => {
      const answer = await hosted.resolveImage({ ...named, src, fresh });
      if (answer.kind !== "url") return answer.kind;
      const response = await fetch(answer.url);
      return new Uint8Array(await response.arrayBuffer());
    };
    await until(async () => (await load(named.src)) !== "missing", "the attachment's row");
    expect(await load(named.src)).toEqual(bytes);
    expect(await load(`attachment:${attachment.id}`)).toEqual(bytes);
    expect(await load("nowhere.png")).toBe("missing");
    expect(await load("javascript:alert(1)")).toBe("missing");

    // The kept URL needs no network; a new one does, and comes when it is back.
    phone.online = false;
    expect(await load(named.src)).toEqual(bytes);
    expect(await load(named.src, true)).toBe("later");
    phone.online = true;
    expect(await load(named.src)).toEqual(bytes);

    const remote = await hosted.resolveImage({ ...named, src: "https://example.com/a.png" });
    expect(remote.kind).toBe("url");
    // Through the hosted API, not from the phone to that server.
    expect(remote.kind === "url" && new URL(remote.url).origin).toBe(new URL(API).origin);
  });
});
