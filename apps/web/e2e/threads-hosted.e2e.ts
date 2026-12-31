// Comments on a hosted page, for someone who may comment but not edit: they see the
// note an agent or a colleague left, and start a comment from the selection toolbar of a
// read-only editor. The workspace is set up through the API; the guest uses a real browser.
// Fails when the stack is down. Run: `bun run test:e2e:hosted`.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type { Browser, BrowserContext, Page } from "playwright";

import { activeEditor, launch, until } from "./helpers.ts";
import { CORE_URL, coreIsUp, startSettingsServer } from "./settings-server.ts";
import type { SettingsServer } from "./settings-server.ts";

if (!(await coreIsUp())) throw new Error(`The hosted API at ${CORE_URL} is not running: start it`);

const PASSWORD = "password1234";
const run = Date.now().toString(36);
const BODY = "This is a filter on the cloud sync peer, not a new mechanism.\n";

let server: SettingsServer;
let browser: Browser;
const contexts: BrowserContext[] = [];

type User = { id: string; email: string; token: string };

async function api<T>(path: string, token: string | null, body?: unknown): Promise<T> {
  const response = await fetch(`${CORE_URL}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${path} -> ${response.status}: ${text}`);
  return (text ? JSON.parse(text) : null) as T;
}

async function createUser(name: string): Promise<User> {
  const email = `${name}-${run}@example.com`;
  const result = await api<{ user: { id: string }; token: string }>("/dev/users", null, {
    email,
    password: PASSWORD,
  });
  return { id: result.user.id, email, token: result.token };
}

beforeAll(async () => {
  server = await startSettingsServer();
  browser = await launch();
});

afterAll(async () => {
  for (const context of contexts) await context.close().catch(() => {});
  await browser?.close();
  server?.stop();
});

// They have not proved the address is theirs, so the invitation waits there.
async function accept(user: User): Promise<void> {
  let token: string | undefined;
  await until(
    async () => {
      const { messages } = await api<{ messages: { data: { kind?: string; token?: string } }[] }>(
        `/dev/outbox?to=${encodeURIComponent(user.email)}`,
        null,
      );
      token = messages.find((m) => m.data.kind !== "verify_email" && m.data.token)?.data.token;
      return token !== undefined;
    },
    10_000,
    "the invitation",
  );
  await api("/v1/invitations/accept", user.token, { token });
}

// A fresh browser: sign in, which opens the workspace.
async function signInAndOpen(email: string, workspaceName: string): Promise<Page> {
  await fetch(`${CORE_URL}/dev/rate-limits/reset`, { method: "POST" }).catch(() => {});
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  contexts.push(context);
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(`[page] ${error.message}`));
  await page.goto(server.url);
  await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
  await page.getByRole("button", { name: /^Workspace:/ }).click();
  await page.getByRole("button", { name: "Sign in…" }).click();
  const dialog = page.getByRole("dialog", { name: /Sign in|Create an account/ });
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByLabel("Password").fill(PASSWORD);
  await dialog.getByRole("button", { name: "Sign in" }).click();
  await dialog.waitFor({ state: "detached" });
  // Signing in opens the person's cloud workspace: the only one a guest has.
  await page.getByTestId("sync-status").waitFor({ timeout: 30_000 });
  await page.getByRole("button", { name: `Workspace: ${workspaceName}, Lydie Cloud` }).waitFor();
  return page;
}

// Selects the first occurrence of `text` in the editor. Not by dragging the mouse: the text moves
// when the comments beside it open.
async function select(page: Page, text: string) {
  await activeEditor(page).evaluate((root, wanted) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const index = node.textContent?.indexOf(wanted) ?? -1;
      if (index === -1) continue;
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + wanted.length);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    throw new Error(`"${wanted}" is not in the editor`);
  }, text);
}

describe("notes and comments, hosted", () => {
  test("a guest with comment access reads a note and comments without editing", async () => {
    const owner = await createUser("owner");
    const guest = await createUser("guest");
    const name = `Threads ${run}`;
    const workspace = await api<{ id: string }>("/v1/workspaces", owner.token, { name });
    const { teamspaces } = await api<{ teamspaces: { id: string; isDefault: boolean }[] }>(
      `/v1/workspaces/${workspace.id}/teamspaces`,
      owner.token,
    );
    const doc = await api<{ id: string }>("/v1/documents", owner.token, {
      workspaceId: workspace.id,
      teamspaceId: teamspaces.find((t) => t.isDefault)!.id,
      title: "Sync scope",
      markdown: BODY,
    });
    await api(`/v1/documents/${doc.id}/threads`, owner.token, {
      body: "Checked against the plan.",
      quote: "not a new mechanism",
    });
    await api(`/v1/documents/${doc.id}/invite`, owner.token, {
      email: guest.email,
      level: "comment",
    });
    await accept(guest);

    const page = await signInAndOpen(guest.email, name);
    await page.getByRole("treeitem").filter({ hasText: "Sync scope" }).first().click();
    const editor = activeEditor(page);
    await editor.getByText("This is a filter").waitFor({ timeout: 30_000 });
    await page.getByText("You can view this page but not edit it.").waitFor({ timeout: 30_000 });

    // The owner's note is marked on its passage, with its card beside the text.
    const note = editor.locator("[data-thread][data-thread-kind=note]");
    await note.waitFor({ timeout: 30_000 });
    expect(await note.textContent()).toBe("not a new mechanism");
    const margin = page.getByRole("complementary", { name: "Comments" });
    await margin.getByText("Checked against the plan.").waitFor();

    // No formatting in the selection toolbar, but a comment can be started.
    await select(page, "cloud sync peer");
    const comment = page.getByRole("button", { name: "Comment", exact: true });
    await comment.waitFor();
    expect(await page.getByRole("button", { name: "Bold" }).count()).toBe(0);
    await comment.click();
    const draft = page.getByRole("region", { name: "New comment" });
    await draft.getByRole("textbox", { name: "Comment" }).fill("Which peer exactly?");
    await draft.getByRole("button", { name: "Comment", exact: true }).click();
    await editor.locator("[data-thread][data-thread-kind=comment]").waitFor({ timeout: 20_000 });
    await page.screenshot({ path: "/tmp/lydie-threads-hosted-guest.png" });

    // It reached the server as the guest's, on the passage; the body is as it was.
    type Thread = { body: string; createdBy: string; anchor: { quote: string } | null };
    let threads: Thread[] = [];
    await until(
      async () => {
        ({ threads } = await api<{ threads: Thread[] }>(
          `/v1/documents/${doc.id}/threads`,
          owner.token,
        ));
        return threads.length === 2;
      },
      20_000,
      "the guest's comment on the server",
    );
    const theirs = threads.find((t) => t.body === "Which peer exactly?");
    expect(theirs).toMatchObject({ createdBy: guest.id, anchor: { quote: "cloud sync peer" } });
    const { body } = await api<{ body: { markdown: string } }>(
      `/v1/documents/${doc.id}`,
      owner.token,
    );
    expect(body.markdown).toBe(BODY);
  });

  test("two people talk about a passage while one of them edits around it", async () => {
    const ada = await createUser("ada");
    const bob = await createUser("bob");
    const name = `Pair ${run}`;
    const workspace = await api<{ id: string }>("/v1/workspaces", ada.token, { name });
    const { teamspaces } = await api<{ teamspaces: { id: string; isDefault: boolean }[] }>(
      `/v1/workspaces/${workspace.id}/teamspaces`,
      ada.token,
    );
    await api("/v1/documents", ada.token, {
      workspaceId: workspace.id,
      teamspaceId: teamspaces.find((t) => t.isDefault)!.id,
      title: "Shared plan",
      markdown: BODY,
    });
    await api(`/v1/workspaces/${workspace.id}/invitations`, ada.token, { email: bob.email });
    await accept(bob);
    const open = async (user: User) => {
      const page = await signInAndOpen(user.email, name);
      await page.getByRole("treeitem").filter({ hasText: "Shared plan" }).first().click();
      await activeEditor(page).getByText("This is a filter").waitFor({ timeout: 30_000 });
      return page;
    };
    const [a, b] = [await open(ada), await open(bob)];
    const soon = { timeout: 20_000 };
    const passage = (page: Page) => activeEditor(page).locator("[data-thread]");
    const card = (page: Page) =>
      page
        .getByRole("complementary", { name: "Comments" })
        .getByRole("article", { name: /^Comment by/ });

    await select(a, "cloud sync peer");
    await a.getByRole("button", { name: "Comment", exact: true }).click();
    const draft = a.getByRole("region", { name: "New comment" });
    await draft.getByRole("textbox", { name: "Comment" }).fill("Which peer?");
    await draft.getByRole("button", { name: "Comment", exact: true }).click();
    await card(b).getByText("Which peer?").waitFor(soon);

    // Bob writes in front of it: the mark stays on its words for both.
    await activeEditor(b)
      .getByText("This is a filter")
      .click({ position: { x: 4, y: 8 } });
    await b.keyboard.press("ControlOrMeta+ArrowUp");
    await b.keyboard.type("Read this first. ", { delay: 10 });
    // Not the whole sentence: Bob's caret, with his name, stands where his words end.
    for (const page of [b, a]) await activeEditor(page).getByText("Read this first.").waitFor(soon);
    for (const page of [a, b]) expect(await passage(page).textContent()).toBe("cloud sync peer");

    await passage(b).click();
    await card(b).getByRole("textbox", { name: "Reply" }).fill("The hosted one.");
    await card(b).getByRole("button", { name: "Reply", exact: true }).click();
    await card(a).getByText("The hosted one.").waitFor(soon);

    // Each edits what they wrote, and the other reads it.
    await passage(a).click();
    const edits = (page: Page) => card(page).getByRole("button", { name: "Edit" });
    await edits(a).first().waitFor();
    expect([await edits(a).count(), await edits(b).count()]).toEqual([1, 1]);
    await edits(a).click();
    await card(a).getByRole("textbox", { name: "Edit comment" }).fill("Which **sync** peer?");
    await a.keyboard.press("ControlOrMeta+Enter");
    await card(b).locator("strong", { hasText: "sync" }).waitFor(soon);
    await b.screenshot({ path: "/tmp/lydie-threads-hosted-pair.png" });

    await card(b).getByRole("button", { name: "Resolve" }).click();
    await until(async () => (await passage(a).count()) === 0, 20_000, "resolved for the other");
  });
});
