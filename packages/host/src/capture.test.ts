import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { uuid } from "@lydie/runtime";
import { queries } from "@lydie/store";
import { createDirectoryBlob, openNodeStore } from "@lydie/store/node";
import type { WorkspaceSummary } from "@lydie/sync";

import { until } from "../test/until.ts";
import { titleOf } from "./capture-item.ts";
import type { CaptureItem } from "./capture-item.ts";
import { createCaptureQueue } from "./capture-queue.ts";
import type { CaptureReport, QueueFiles } from "./capture-queue.ts";
import { CaptureHeld, saveHosted, saveLocal } from "./capture-save.ts";
import { shareDestinations, widgetPages } from "./capture-widget.ts";
import { createLocalImages } from "./local-images.ts";
import { openLocalWorkspace } from "./local-workspace.ts";
import { createMobileSession } from "./session.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const bytes = (text: string) => new TextEncoder().encode(text);
const hosted = { kind: "hosted", workspaceId: uuid(), userId: "u1", name: "Acme" } as const;

const shared = (item: Partial<CaptureItem>): CaptureItem => ({
  version: 1,
  id: uuid(),
  createdAt: "2026-12-27T10:00:00Z",
  title: "",
  note: "",
  files: [],
  destination: { kind: "local" },
  ...item,
});

// The shared folder: descriptions as the extension writes them, and the files' bytes by id.
function folder(items: (CaptureItem | string)[], contents: Record<string, string> = {}) {
  const entries = new Map(
    items.map((item) =>
      typeof item === "string" ? [uuid(), item] : [item.id, JSON.stringify(item)],
    ),
  );
  const files: QueueFiles = {
    list: async () => [...entries].map(([id, json]) => ({ id, json })),
    write: async (id, json) => void entries.set(id, json),
    remove: async (id) => void entries.delete(id),
    read: async (_item, id) => (id in contents ? bytes(contents[id]!) : null),
    asJpeg: async (_item, id) => bytes(`jpeg of ${contents[id]}`),
  };
  return { entries, files };
}

async function phone() {
  const dir = mkdtempSync(join(tmpdir(), "lydie-capture-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = await openNodeStore({ path: join(dir, "workspace.sqlite") });
  cleanups.push(() => store.close());
  const directory = createDirectoryBlob(join(dir, "attachments"));
  const blob = {
    ...directory,
    has: (key: string) => directory.has!(key),
    urlOf: (key: string) => key,
  };
  const workspace = await openLocalWorkspace(store, blob);
  const images = createLocalImages(workspace, blob);
  const page = async (id: string) => {
    const doc = await store.getDoc(id);
    return doc && { title: doc.document.title, markdown: doc.body?.markdown ?? "" };
  };
  const attached = async (documentId: string) =>
    (await store.query(queries.attachments(workspace.workspaceId, { documentId })))
      .map(({ filename, contentType }) => `${filename} ${contentType}`)
      .toSorted();
  return { workspace: { ...workspace, images, blob }, page, attached };
}

// A hosted core that keeps what it is sent, as strict about ids as the real one.
function cloud(options: { failOnce?: string; refuse?: string } = {}) {
  let { failOnce } = options;
  const documents = new Map<string, Record<string, unknown>>();
  const attachments = new Map<string, Record<string, unknown>>();
  const uploads: string[] = [];
  const refusal = (status: number, code: string) =>
    Response.json({ error: { code, message: `Refused: ${code}` } }, { status });
  const session = createMobileSession({
    baseUrl: "https://api.test",
    secrets: {
      get: async () =>
        JSON.stringify({ token: "t", user: { id: "u1", email: "maya@example.com", name: "Maya" } }),
      set: async () => {},
      delete: async () => {},
    },
    version: "0.1.0",
    system: "iPhone",
    async fetch(input, init) {
      const { pathname } = new URL(String(input));
      if (pathname === options.refuse) return refusal(400, "invalid_input");
      if (pathname === "/bytes") {
        uploads.push(await new Response(init!.body).text());
        return new Response();
      }
      const body = JSON.parse(init!.body as string) as Record<string, unknown>;
      if (pathname === "/v1/attachments/uploads") {
        return Response.json({
          upload: { method: "PUT", url: "https://files.test/bytes", headers: {} },
        });
      }
      const rows = pathname === "/v1/documents" ? documents : attachments;
      if (rows.has(body.id as string)) return refusal(409, "conflict");
      rows.set(body.id as string, body);
      if (pathname === failOnce) {
        failOnce = undefined;
        // It was stored, and the answer got lost.
        throw new TypeError("Network down");
      }
      return Response.json(body);
    },
  });
  return { session, documents, attachments, uploads };
}

test("a shared link, a text and files each become a page with all of it", async () => {
  const { workspace, page, attached } = await phone();
  const link = shared({ title: "A recipe", note: "For Sunday", url: "https://example.com/soup" });
  const text = shared({ title: "First line", text: "First line\nand a second" });
  const [photo, scan] = [uuid(), uuid()];
  const both = shared({
    title: "Trip",
    files: [
      { id: photo, name: "IMG_1.HEIC", type: "image/heic" },
      { id: scan, name: "Ticket #1.pdf", type: "application/pdf" },
    ],
  });
  const { files } = folder([], { [photo]: "photo", [scan]: "pdf" });
  for (const item of [link, text, both]) await saveLocal(item, files, workspace);

  expect(await page(link.id)).toEqual({
    title: "A recipe",
    markdown: "For Sunday\n\nhttps://example.com/soup\n",
  });
  expect(await page(text.id)).toEqual({ title: "First line", markdown: "and a second\n" });
  expect((await page(both.id))!.markdown).toBe("![[IMG_1.jpg]]\n\n![[Ticket -1.pdf]]\n");
  expect(await attached(both.id)).toEqual([
    "IMG_1.jpg image/jpeg",
    "Ticket -1.pdf application/pdf",
  ]);
});

test("a save cut short is finished by the next one, once, beside what was written meanwhile", async () => {
  const { workspace, page, attached } = await phone();
  const [one, two] = [uuid(), uuid()];
  const item = shared({
    title: "Trip",
    files: [
      { id: one, name: "a.png", type: "image/png" },
      { id: two, name: "b.png", type: "image/png" },
    ],
  });
  await expect(saveLocal(item, folder([], { [one]: "a" }).files, workspace)).rejects.toThrow(
    "missing",
  );
  await workspace.runtime.execute("doc.updateBody", { id: item.id, markdown: "My words\n" });

  const { files } = folder([], { [one]: "a", [two]: "b" });
  await saveLocal(item, files, workspace);
  await saveLocal(item, files, workspace);
  expect(await attached(item.id)).toEqual(["a.png image/png", "b.png image/png"]);
  expect((await page(item.id))!.markdown.trim()).toBe("My words\n\n![[a.png]]\n\n![[b.png]]");
});

test("a page made from a shared item and then deleted does not come back", async () => {
  const { workspace } = await phone();
  const item = shared({ title: "Gone", text: "text" });
  await saveLocal(item, folder([]).files, workspace);
  await workspace.runtime.execute("doc.delete", { id: item.id });
  await saveLocal(item, folder([]).files, workspace);
  expect((await workspace.store.getDoc(item.id))!.document.deletedAt).not.toBeNull();
});

test("a hosted item is private, and an answer that got lost makes no second page or file", async () => {
  for (const failOnce of ["/v1/documents", "/v1/attachments"]) {
    const { session, documents, attachments, uploads } = cloud({ failOnce });
    await session.load();
    const file = uuid();
    const item = shared({
      title: "Trip",
      files: [{ id: file, name: "a.png", type: "image/png" }],
      destination: hosted,
    });
    const { files } = folder([], { [file]: "a" });
    await expect(saveHosted(item, files, session)).rejects.toMatchObject({ kind: "waiting" });
    await saveHosted(item, files, session);
    expect([...documents.values()]).toEqual([
      expect.objectContaining({ id: item.id, teamspaceId: null, markdown: "![[a.png]]\n" }),
    ]);
    expect([...attachments.values()]).toEqual([
      expect.objectContaining({ id: file, documentId: item.id, filename: "a.png" }),
    ]);
    expect(uploads[0]).toBe("a");
  }
});

test("a file the server refuses leaves no page, and another account's item is not sent", async () => {
  const { session, documents } = cloud({ refuse: "/v1/attachments/uploads" });
  await session.load();
  const file = uuid();
  const item = shared({
    files: [{ id: file, name: "a.png", type: "image/png" }],
    destination: hosted,
  });
  const { files } = folder([], { [file]: "a" });
  await expect(saveHosted(item, files, session)).rejects.toMatchObject({ kind: "refused" });
  const theirs = shared({ title: "Theirs", destination: { ...hosted, userId: "u2" } });
  await expect(saveHosted(theirs, files, session)).rejects.toMatchObject({ kind: "waiting" });
  expect(documents.size).toBe(0);
});

test("only what was saved leaves the queue; the rest is told once and can go to this phone", async () => {
  const errors = spyOn(console, "error").mockImplementation(() => {});
  cleanups.push(() => errors.mockRestore());
  const stuck = shared({ title: "Stuck", destination: hosted });
  const fine = shared({ title: "Fine" });
  const { entries, files } = folder([stuck, "{ half", fine]);
  const reports: CaptureReport[] = [];
  const queue = createCaptureQueue({
    files,
    async save({ destination }) {
      if (destination.kind === "hosted") throw new Error("No room");
    },
    onReport: (report) => reports.push(report),
  });
  await Promise.all([queue.drain(), queue.drain()]);
  expect(entries.has(fine.id)).toBe(false);
  expect(entries.size).toBe(2);
  expect(reports).toHaveLength(1);
  expect(reports[0]!.saved.map(({ id }) => id)).toEqual([fine.id]);
  expect(
    queue
      .getSnapshot()
      .held.map(({ reason }) => reason)
      .toSorted(),
  ).toEqual(["No room", "What was shared could not be read."]);

  await queue.redirect(stuck.id, { kind: "local" });
  expect(entries.has(stuck.id)).toBe(false);
  expect(queue.getSnapshot().held).toHaveLength(1);
});

test("an item sent elsewhere or thrown away while it is being saved ends where the person said", async () => {
  const [moved, thrown] = [
    shared({ title: "Moved", destination: hosted }),
    shared({ title: "Thrown away", destination: hosted, createdAt: "2026-12-27T11:00:00Z" }),
  ];
  const { entries, files } = folder([moved, thrown]);
  const tries: string[] = [];
  let isSlow = false;
  let fail = () => {};
  const queue = createCaptureQueue({
    files,
    async save({ title, destination }) {
      tries.push(`${title}: ${destination.kind}`);
      if (destination.kind === "local") return;
      if (isSlow) await new Promise<void>((resolve) => (fail = resolve));
      throw new CaptureHeld("waiting", "Waiting for a connection.");
    },
    onReport: () => {},
  });
  await queue.drain();
  isSlow = true;
  tries.length = 0;
  const draining = queue.drain();
  await until(() => tries.length === 1, "the next try");
  const redirected = queue.redirect(moved.id, { kind: "local" });
  await queue.discard(thrown.id);
  isSlow = false;
  fail();
  await Promise.all([draining, redirected]);
  expect(tries).toEqual(["Moved: hosted", "Moved: local"]);
  expect(entries.size).toBe(0);
  expect(queue.getSnapshot()).toEqual({ busy: false, held: [] });
});

test("a long title is cut between characters", () => {
  expect(titleOf(shared({ title: `a${"😀".repeat(200)}` }))).toBe(`a${"😀".repeat(127)}`);
});

test("the share sheet offers this account's workspaces, also offline, and none after signing out", () => {
  const user = { id: "u1", email: "maya@example.com", name: "Maya", image: null };
  const account = { status: "signed-in", token: "t", user } as const;
  const listed = [
    { id: "w1", name: "Acme", role: "member" },
    { id: "w2", name: "Client", role: "guest" },
  ] as WorkspaceSummary[];
  const acme = { kind: "hosted", workspaceId: "w1", userId: "u1", name: "Acme" } as const;
  const online = shareDestinations(account, listed, null, "w1");
  expect(online).toEqual({ current: acme, destinations: [{ kind: "local" }, acme] });
  expect(shareDestinations(account, null, online, "w1")).toEqual(online);
  const other = { ...account, user: { ...user, id: "u2" } };
  const phoneOnly = {
    current: { kind: "local" as const },
    destinations: [{ kind: "local" as const }],
  };
  expect(shareDestinations(other, null, online, null)).toEqual(phoneOnly);
  expect(shareDestinations({ status: "signed-out" }, null, online, null)).toEqual(phoneOnly);
});

test("a widget lists the pages opened last, then changed ones, and none from the trash", () => {
  const page = (id: string, deletedAt: string | null = null) => ({ id, title: id, deletedAt });
  const opened = ["b", "trashed", "a"].map((id) => ({ id, at: 0 }));
  const known = [page("a"), page("b"), page("trashed", "2026-01-01")];
  expect(widgetPages(opened, known, [page("c"), page("a")]).map(({ id }) => id)).toEqual([
    "b",
    "a",
    "c",
  ]);
});
