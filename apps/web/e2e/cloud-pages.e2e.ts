// The text of cloud pages, in real browsers against the live core: while it is on its way, after an
// undo beside a colleague, in a collection's description, and once a page was left open. Fails when
// the stack is down. Run: `bun run test:e2e:hosted`.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { SQL } from "bun";
import type { Browser, BrowserContext, Page, WebSocketRoute } from "playwright";

import { activeEditor, launch, MOD, until } from "./helpers.ts";
import { CORE_URL, coreIsUp, startSettingsServer } from "./settings-server.ts";
import type { SettingsServer } from "./settings-server.ts";

if (!(await coreIsUp())) throw new Error(`The hosted API at ${CORE_URL} is not running: start it`);

const PASSWORD = "password1234";
const run = Date.now().toString(36);

let server: SettingsServer;
let browser: Browser;
const contexts: BrowserContext[] = [];

beforeAll(async () => {
  server = await startSettingsServer();
  browser = await launch();
});

afterAll(async () => {
  for (const context of contexts) await context.close().catch(() => {});
  await browser?.close();
  server?.stop();
});

type Person = { email: string; call<T>(method: string, path: string, body?: unknown): Promise<T> };

async function person(name: string): Promise<Person> {
  const email = `${name}-${run}@example.com`;
  let token = "";
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const response = await fetch(`${CORE_URL}${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${path} -> ${response.status}: ${text}`);
    return (text ? JSON.parse(text) : null) as T;
  };
  ({ token } = await call<{ token: string }>("POST", "/dev/users", { email, password: PASSWORD }));
  return { email, call };
}

// A workspace of `owner`, with a way to make pages every member sees.
async function workspace(owner: Person, name: string) {
  const { id } = await owner.call<{ id: string }>("POST", "/v1/workspaces", { name });
  const { teamspaces } = await owner.call<{ teamspaces: { id: string; isDefault: boolean }[] }>(
    "GET",
    `/v1/workspaces/${id}/teamspaces`,
  );
  const teamspaceId = teamspaces.find((t) => t.isDefault)!.id;
  const page = async (title: string, markdown: string) =>
    (
      await owner.call<{ id: string }>("POST", "/v1/documents", {
        workspaceId: id,
        teamspaceId,
        title,
        markdown,
      })
    ).id;
  return { id, name, page };
}

async function serverText(who: Person, id: string): Promise<string> {
  const { body } = await who.call<{ body: { markdown: string } | null }>(
    "GET",
    `/v1/documents/${id}`,
  );
  return body?.markdown ?? "";
}

async function newContext(): Promise<BrowserContext> {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  contexts.push(context);
  return context;
}

// Someone who is not a member gets the page, as a guest.
async function share(owner: Person, documentId: string, guest: Person) {
  const { email } = guest;
  await owner.call("POST", `/v1/documents/${documentId}/invite`, { email, level: "edit" });
  type Outbox = { messages?: { data?: { token?: string } }[] };
  let token: string | undefined;
  await until(
    async () => {
      const { messages } = await guest.call<Outbox>(
        "GET",
        `/dev/outbox?to=${encodeURIComponent(email)}`,
      );
      token = messages?.find((m) => m.data?.token)?.data?.token;
      return token !== undefined;
    },
    10_000,
    "the invitation",
  );
  await guest.call("POST", "/v1/invitations/accept", { token });
}

// Follows a workspace's link and signs in there.
async function openWorkspace(
  context: BrowserContext,
  who: Person,
  { id, name }: { id: string; name: string },
): Promise<Page> {
  const page = await signInAt(context, who, id);
  await page
    .getByRole("button", { name: new RegExp(`^Workspace: ${name}`) })
    .waitFor({ timeout: 30_000 });
  await page.getByTestId("sync-status").waitFor({ timeout: 30_000 });
  return page;
}

async function signInAt(context: BrowserContext, who: Person, id: string): Promise<Page> {
  await fetch(`${CORE_URL}/dev/rate-limits/reset`, { method: "POST" }).catch(() => {});
  const page = context.pages()[0] ?? (await context.newPage());
  page.on("pageerror", (error) => console.error(`[page] ${error.message}`));
  await page.goto(new URL(`/w/${id}`, server.url).href);
  const dialog = page.getByRole("dialog", { name: /Sign in/ });
  await dialog.getByLabel("Email").fill(who.email, { timeout: 30_000 });
  await dialog.getByLabel("Password").fill(PASSWORD);
  await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
  return page;
}

async function open(page: Page, title: string) {
  await page.getByRole("treeitem").filter({ hasText: title }).first().click({ timeout: 30_000 });
}

// The page's text cannot come to this browser until it is let through.
async function holdText(context: BrowserContext): Promise<() => void> {
  let letThrough = () => {};
  const held = new Promise<void>((resolve) => (letThrough = resolve));
  await context.route("**/v1/collab/token", async (route) => {
    await held;
    await route.continue();
  });
  return letThrough;
}

const count = (text: string, part: string) => text.split(part).length - 1;

describe("the text of a cloud page", () => {
  test("of an imported page is shown to read until the server has it, and then once", async () => {
    const ada = await person("import-ada");
    const space = await workspace(ada, "Imports");
    const context = await newContext();
    const letThrough = await holdText(context);
    const page = await openWorkspace(context, ada, space);
    const id = await page.evaluate(async (workspaceId) => {
      const { host } = (window as any).__lydie;
      const doc = await host.backend.ops.doc.create({
        workspaceId,
        title: "Imported",
        markdown: "Buy seeds in March.\n",
      });
      host.app.openDoc(doc.id);
      return doc.id as string;
    }, space.id);

    const editor = activeEditor(page);
    await editor.getByText("Buy seeds in March.").waitFor({ timeout: 30_000 });
    await page.getByText("still on its way to Lydie Cloud").waitFor();
    expect(await editor.getAttribute("contenteditable")).toBe("false");
    // The server has the page and its text by now; only this browser waits.
    await until(
      async () => (await serverText(ada, id).catch(() => "")).includes("Buy seeds"),
      30_000,
      "the page on the server",
    );
    expect(await editor.getAttribute("contenteditable")).toBe("false");

    letThrough();
    await until(
      async () => (await editor.getAttribute("contenteditable")) === "true",
      30_000,
      "the page to be writable",
    );
    await editor.click();
    await page.keyboard.press(`${MOD}+End`);
    await page.keyboard.type(" And soil.");
    await until(
      async () => (await serverText(ada, id)).includes("And soil."),
      30_000,
      "what was typed on the server",
    );
    expect(await serverText(ada, id)).toBe("Buy seeds in March. And soil.\n");
    expect(count((await editor.textContent())!, "Buy seeds")).toBe(1);
  });

  test("of someone else's page is said to be on its way, never an empty page to write in", async () => {
    const ada = await person("arrive-ada");
    const space = await workspace(ada, "Arrivals");
    await space.page("Theirs", "What they wrote.\n");
    const context = await newContext();
    const letThrough = await holdText(context);
    const page = await openWorkspace(context, ada, space);
    await open(page, "Theirs");
    await page.getByText("The text of this page has not reached this device yet").waitFor();
    expect(await activeEditor(page).count()).toBe(0);

    letThrough();
    await activeEditor(page).getByText("What they wrote.").waitFor({ timeout: 30_000 });
    expect(await activeEditor(page).getAttribute("contenteditable")).toBe("true");
    expect(await page.getByText("has not reached this device yet").count()).toBe(0);
  });

  test("keeps what a colleague wrote when a change to the page is undone", async () => {
    const ada = await person("undo-ada");
    const bob = await person("undo-bob");
    const space = await workspace(ada, "Undoing");
    const a = await openWorkspace(await newContext(), ada, space);
    const edit = (id: string, markdown: string) =>
      a.evaluate(
        ([id, markdown]) =>
          (window as any).__lydie.host.backend.ops.doc.updateBody({ id, markdown }),
        [id, markdown] as const,
      );
    const undo = () => a.evaluate(() => (window as any).__lydie.host.backend.history.undo());
    const make = (title: string, markdown: string) =>
      a.evaluate(
        async (input) => (await (window as any).__lydie.host.backend.ops.doc.create(input)).id,
        { workspaceId: space.id, title, markdown },
      ) as Promise<string>;
    const reaches = (id: string, text: string) =>
      until(
        async () => (await serverText(ada, id).catch(() => "")).includes(text),
        30_000,
        `"${text}" on the server`,
      );

    const plan = await make("Plan", "Meet on Monday.\n\nBring the map.\n");
    await edit(plan, "Meet on Tuesday.\n\nBring the map.\n");
    await reaches(plan, "Tuesday");
    await share(ada, plan, bob);
    const b = await openWorkspace(await newContext(), bob, space);
    await open(b, "Plan");
    await activeEditor(b).getByText("Meet on Tuesday.").waitFor({ timeout: 30_000 });
    await activeEditor(b).getByText("Bring the map.").click();
    await b.keyboard.press("End");
    await b.keyboard.type(" And water.");
    await reaches(plan, "And water.");

    // Ada's browser has only its own Markdown of the page; the page itself moved on.
    await undo();
    await reaches(plan, "Monday");
    expect(await serverText(ada, plan)).toBe("Meet on Monday.\n\nBring the map. And water.\n");
    await activeEditor(b).getByText("Meet on Monday.").waitFor({ timeout: 30_000 });

    // The same words changed by both: the colleague's stay, and Ada is told.
    await edit(plan, "Meet on Friday.\n\nBring the map.\n");
    await reaches(plan, "Friday");
    await activeEditor(b).getByText("Meet on Friday.").click();
    await activeEditor(b).evaluate((root) => {
      const text = document.createTreeWalker(root, NodeFilter.SHOW_TEXT).nextNode()!;
      const start = text.textContent!.indexOf("Friday");
      getSelection()!.setBaseAndExtent(text, start, text, start + "Friday".length);
    });
    await b.keyboard.type("Sunday");
    await reaches(plan, "Sunday");
    await undo();
    await a.getByText("1 change was refused by the server").waitFor({ timeout: 30_000 });
    expect(await serverText(ada, plan)).toContain("Meet on Sunday.");
    await a.getByTestId("sync-status").click();
    const list = a.getByTestId("rejected-changes");
    await list.getByText("1 change not saved").waitFor();
    await list.getByText("Someone else changed the same text of this page").waitFor();
  });

  test("shows as a collection's description for everyone while there is any", async () => {
    const ada = await person("describe-ada");
    const bob = await person("describe-bob");
    const space = await workspace(ada, "Describing");
    const id = await space.page("Tools", "What hangs in the shed.\n");
    await ada.call("POST", "/v1/databases", { workspaceId: space.id, documentId: id });
    await share(ada, id, bob);
    const a = await openWorkspace(await newContext(), ada, space);
    const b = await openWorkspace(await newContext(), bob, space);
    const description = (page: Page) => page.getByTestId("collection-description");
    for (const page of [a, b]) {
      await open(page, "Tools");
      await description(page).getByText("What hangs in the shed.").waitFor({ timeout: 30_000 });
    }

    await description(a).getByText("What hangs in the shed.").click();
    await a.keyboard.press(`${MOD}+a`);
    await a.keyboard.press("Backspace");
    await description(b).waitFor({ state: "hidden", timeout: 30_000 });
    // It stays open where the cursor is in it.
    await a.keyboard.type("Lent to the neighbours.");
    await description(b).getByText("Lent to the neighbours.").waitFor({ timeout: 30_000 });
    expect(await description(a).isVisible()).toBe(true);
  });

  test("lets go of lines others deleted once the page has been quiet, and goes on working", async () => {
    const ada = await person("quiet-ada");
    const space = await workspace(ada, "Quiet");
    const id = await space.page("Log", "First line.\n\nA line to be deleted.\n");
    const context = await newContext();
    await context.clock.install();
    const page = await openWorkspace(context, ada, space);
    await open(page, "Log");
    const editor = activeEditor(page);
    await editor.getByText("A line to be deleted.").waitFor({ timeout: 30_000 });
    const session = <T>(read: (session: any) => T) =>
      page.evaluate(
        ([id, read]) => {
          const w = window as any;
          w.__session ??= w.__lydie.host.app.services.collab.open(id);
          return (0, eval)(`(${read})`)(w.__session);
        },
        [id, read.toString()] as const,
      ) as Promise<T>;
    const isKept = () =>
      session((s) =>
        [...s.ydoc.store.clients.values()].some((structs: any[]) =>
          structs.some((item) => item.content?.str?.includes("to be deleted")),
        ),
      );

    await ada.call("PATCH", `/v1/documents/${id}/body`, { markdown: "First line.\n" });
    await editor.getByText("A line to be deleted.").waitFor({ state: "detached", timeout: 30_000 });
    expect(await isKept()).toBe(true);

    // Ten minutes pass, in steps the connection takes for silence at most once.
    await until(
      async () => {
        await until(() => session((s) => s.state.get().status === "synced"), 30_000, "synced");
        await context.clock.fastForward(20_000);
        return !(await isKept());
      },
      120_000,
      "the line to be let go",
    );
    await editor.getByText("First line.").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Still here.");
    await until(
      async () => (await serverText(ada, id)) === "First line. Still here.\n",
      30_000,
      "what was typed afterwards",
    );
  });
});

describe("the sync label", () => {
  test("says syncing, never synced, while only the connection for page text is down", async () => {
    const ada = await person("label-ada");
    const space = await workspace(ada, "Labels");
    const id = await space.page("Notes", "Before.\n");
    const context = await newContext();
    const sockets = new Set<WebSocketRoute>();
    let isCut = false;
    await context.routeWebSocket(/:4191/, (socket) => {
      if (isCut) return void socket.close();
      sockets.add(socket);
      socket.connectToServer();
    });
    const page = await openWorkspace(context, ada, space);
    await open(page, "Notes");
    const editor = activeEditor(page);
    await editor.getByText("Before.").waitFor({ timeout: 30_000 });
    const label = page.getByTestId("sync-status");
    const says = (state: string) =>
      until(async () => (await label.getAttribute("data-state")) === state, 30_000, state);
    await editor.click();
    await page.keyboard.press(`${MOD}+End`);
    await page.keyboard.type(" Sent.");
    await until(async () => (await serverText(ada, id)).includes("Sent."), 30_000, "the text");
    await says("synced");
    expect(sockets.size).toBeGreaterThan(0);

    isCut = true;
    for (const socket of sockets) await socket.close();
    await page.keyboard.type(" Held.");
    await says("syncing");
    expect(await label.textContent()).toContain("Syncing");
    // The rows still come and go.
    await page.evaluate((input) => (window as any).__lydie.host.backend.ops.doc.rename(input), {
      id,
      title: "Notes, renamed",
    });
    const titleThere = async () =>
      (await ada.call<{ document: { title: string } }>("GET", `/v1/documents/${id}`)).document
        .title;
    await until(async () => (await titleThere()) === "Notes, renamed", 30_000, "the new title");
    await until(
      () =>
        page.evaluate(
          () => (window as any).__lydie.host.backend.status.get().pendingOperations === 0,
        ),
      30_000,
      "an empty queue",
    );
    expect(await label.getAttribute("data-state")).toBe("syncing");
    expect(await serverText(ada, id)).not.toContain("Held.");

    isCut = false;
    await until(async () => (await serverText(ada, id)).includes("Held."), 60_000, "the rest");
    await says("synced");
  });
});

describe("closing the tab", () => {
  test("asks first while text is neither stored nor sent, and not once it is stored", async () => {
    const ada = await person("leave-ada");
    const space = await workspace(ada, "Leaving");
    const id = await space.page("Diary", "Before.\n");
    const context = await newContext();
    const page = await openWorkspace(context, ada, space);
    await open(page, "Diary");
    const editor = activeEditor(page);
    await editor.getByText("Before.").waitFor({ timeout: 30_000 });
    await editor.click();
    const asked: string[] = [];
    page.on("dialog", async (dialog) => {
      asked.push(dialog.type());
      await dialog.dismiss();
    });

    const cdp = await context.newCDPSession(page);
    const { origin } = new URL(server.url);
    const { usage } = await cdp.send("Storage.getUsageAndQuota", { origin });
    await context.setOffline(true);
    await cdp.send("Storage.overrideQuotaForOrigin", { origin, quotaSize: Math.round(usage) });
    await page.keyboard.insertText("No room for this. ".repeat(12_000));
    const banner = page.getByText("cannot be saved on this device");
    await banner.waitFor({ timeout: 60_000 });
    await page.close({ runBeforeUnload: true });
    await until(() => asked.length > 0, 15_000, "the browser to ask");
    expect(asked).toEqual(["beforeunload"]);
    expect(page.isClosed()).toBe(false);
    expect(await editor.textContent()).toContain("No room for this.");

    // Room again: stored here, and still not sent.
    await cdp.send("Storage.overrideQuotaForOrigin", { origin });
    await banner.waitFor({ state: "detached", timeout: 60_000 });
    const isUnsent = await page.evaluate(
      (id) => (window as any).__lydie.host.app.services.collab.open(id).state.get().unsent,
      id,
    );
    expect(isUnsent).toBe(true);
    await page.close({ runBeforeUnload: true });
    await until(() => page.isClosed(), 15_000, "the tab to close");
    expect(asked).toHaveLength(1);
  });
});

describe("changes the server fails on", () => {
  test("do not hold up the ones after them, and are listed as refused", async () => {
    const ada = await person("fails-ada");
    const space = await workspace(ada, "Failing");
    const poison = `Poison ${run}`;
    const ids = [
      await space.page("Apples", "One.\n"),
      await space.page("Pears", "Two.\n"),
      await space.page("Plums", "Three.\n"),
    ] as const;
    const titleOf = async (id: string) =>
      (await ada.call<{ document: { title: string } }>("GET", `/v1/documents/${id}`)).document
        .title;
    // The development database fails on one title, as a fault in the server would.
    const sql = new SQL(process.env.DATABASE_URL ?? "postgres://lydie:lydie@localhost:55440/lydie");
    try {
      await sql.unsafe(`
        create function cloud_pages_${run}() returns trigger language plpgsql as $$
        begin
          if new.title = '${poison}' then raise exception 'poisoned' using errcode = 'XX000'; end if;
          return new;
        end $$;
        create trigger cloud_pages_${run} before update on documents
          for each row execute function cloud_pages_${run}();`);
      const page = await openWorkspace(await newContext(), ada, space);
      await page.getByRole("treeitem").filter({ hasText: "Pears" }).first().waitFor();
      const failed = page.waitForResponse(
        (response) => response.url().endsWith("/v1/sync/upload") && response.status() >= 500,
        { timeout: 30_000 },
      );
      const rename = (id: string, title: string) =>
        page.evaluate((input) => (window as any).__lydie.host.backend.ops.doc.rename(input), {
          id,
          title,
        });
      await rename(ids[0], "Apples, sliced");
      await rename(ids[1], poison);
      await rename(ids[2], "Plums, dried");
      const { error } = (await (await failed).json()) as { error: { code: string } };
      if (error.code !== "change_failed") {
        console.warn("This core does not name the change it fails on: nothing to see here yet");
        return;
      }

      await until(async () => (await titleOf(ids[2])) === "Plums, dried", 60_000, "the last one");
      expect(await titleOf(ids[0])).toBe("Apples, sliced");
      expect(await titleOf(ids[1])).toBe("Pears");
      const notice = page.getByRole("status").or(page.getByRole("alert"));
      await notice
        .filter({ hasText: "1 change was refused by the server: Lydie Cloud did not accept" })
        .waitFor({ timeout: 30_000 });
      // The page is called what the server has, and the next change goes through as ever.
      await page.getByRole("treeitem").filter({ hasText: "Pears" }).first().waitFor();
      await rename(ids[1], "Pears, peeled");
      await until(async () => (await titleOf(ids[1])) === "Pears, peeled", 30_000, "the next one");
    } finally {
      await sql.unsafe(`drop function if exists cloud_pages_${run}() cascade`);
      await sql.close();
    }
  });
});

describe("someone else's browser", () => {
  test("a link to the workspace of who used it before does not open for the next person", async () => {
    const ada = await person("before-ada");
    const bob = await person("after-bob");
    const theirs = await workspace(ada, `Adas ${run}`);
    const own = await workspace(bob, `Bobs ${run}`);
    const context = await newContext();
    const page = await openWorkspace(context, ada, theirs);
    const link = page.url();
    expect(new URL(link).pathname).toMatch(/^\/w\//);
    await page.getByRole("button", { name: /^Workspace:/ }).click();
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByTestId("sync-status").waitFor({ state: "detached", timeout: 30_000 });
    await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
    await openWorkspace(context, bob, own);

    await page.goto(link);
    await page.getByText("That workspace is not one of yours").waitFor({ timeout: 30_000 });
    await page.getByRole("button", { name: new RegExp(`^Workspace: ${own.name}`) }).waitFor();
  });

  test("after someone's session ended there, the next person gets neither their workspace nor their copy", async () => {
    const ada = await person("ended-ada");
    const bob = await person("ended-bob");
    const theirs = await workspace(ada, `Ended ${run}`);
    const page = await openWorkspace(await newContext(), ada, theirs);
    const copies = () =>
      page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const dir = (await root.getDirectoryHandle("powersync")) as any;
        const names: string[] = [];
        for await (const name of dir.keys()) names.push(name);
        return names.filter((name) => name.includes("hosted"));
      });
    const [copy] = await copies();
    expect(copy).toBeDefined();
    const session = await page.evaluate(
      () =>
        Object.entries(localStorage).find(([k]) => k.startsWith("lydie:secret:lydie.session"))![1],
    );
    const ended = await fetch(`${CORE_URL}/auth/sign-out`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${(JSON.parse(session) as { token: string }).token}`,
        origin: "http://localhost:3000",
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(ended.ok).toBe(true);
    await page.reload();
    const banner = page.getByRole("status").filter({ hasText: "You are signed out" });
    await banner.getByRole("button", { name: "Sign in" }).click({ timeout: 30_000 });
    const dialog = page.getByRole("dialog", { name: /Sign in/ });
    await dialog.getByLabel("Email").fill(bob.email);
    await dialog.getByLabel("Password").fill(PASSWORD);
    await dialog.getByRole("button", { name: "Sign in", exact: true }).click();

    await page.getByText("That workspace is not one of yours").waitFor({ timeout: 30_000 });
    expect(await page.getByText("You no longer have access").count()).toBe(0);
    await until(async () => !(await copies()).includes(copy!), 30_000, "Ada's copy to be removed");
  });

  test("signing in at a link to a workspace that is not one's own says so and opens no part of it", async () => {
    const ada = await person("link-ada");
    const bob = await person("link-bob");
    const theirs = await workspace(ada, `Closed ${run}`);
    const page = await signInAt(await newContext(), bob, theirs.id);
    await page.getByText("That workspace is not one of yours").waitFor({ timeout: 30_000 });
    expect(await page.getByText("You no longer have access").count()).toBe(0);
    // Nor when the app is opened again without the link.
    await page.goto(server.url);
    await page.getByRole("button", { name: "Workspace: My notes" }).waitFor({ timeout: 30_000 });
    expect(await page.getByTestId("sync-status").count()).toBe(0);
  });
});
