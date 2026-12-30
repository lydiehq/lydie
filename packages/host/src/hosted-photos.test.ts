import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { uuid } from "@lydie/runtime";
import type { Store } from "@lydie/store";
import { createDirectoryBlob } from "@lydie/store/node";
import type { ApiClient } from "@lydie/sync";

import { createPhone } from "../test/phone.ts";
import type { Phone } from "../test/phone.ts";
import { until } from "../test/until.ts";
import { createImageResolver } from "./hosted-images.ts";
import type { AccountFiles } from "./hosted-photos.ts";
import { signOut, UnsentChangesError } from "./hosted-workspace.ts";

const workspaceId = uuid();
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// The parts of the hosted API an upload meets. It knows a page once its creation has arrived.
function startServer() {
  const pages = new Set<string>();
  const stored: string[] = [];
  const log: string[] = [];
  const server = {
    refuse: null as string | null,
    log,
    stored,
    url: "",
  };
  const http = Bun.serve({
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/v1/sync/upload") {
        const { operations } = (await request.json()) as {
          operations: { id: string; operation: string; input: { id: string } }[];
        };
        for (const { operation, input } of operations) {
          log.push(operation);
          if (operation === "doc.create") pages.add(input.id);
        }
        return Response.json({
          results: operations.map(({ id }) => ({ id, status: "applied" })),
        });
      }
      if (pathname === "/v1/attachments/uploads") {
        const { documentId } = (await request.json()) as { documentId: string };
        const code = !pages.has(documentId) ? "not_found" : server.refuse ? "invalid_input" : null;
        log.push(`prepare${code ? ` ${code}` : ""}`);
        if (code)
          return Response.json(
            { error: { code, message: server.refuse ?? "No such page" } },
            { status: code === "not_found" ? 404 : 400 },
          );
        return Response.json({
          upload: { method: "PUT", url: `${server.url}/bucket`, headers: {} },
        });
      }
      if (pathname === "/bucket") {
        stored.push(await request.text());
        return new Response();
      }
      return Response.json({ error: { code: "internal", message: "Not here" } }, { status: 503 });
    },
  });
  server.url = `http://127.0.0.1:${http.port}`;
  cleanups.push(() => http.stop(true));
  return server;
}

function accountFiles(): AccountFiles {
  const dir = mkdtempSync(join(tmpdir(), "lydie-account-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const blob = createDirectoryBlob(dir);
  return {
    ...blob,
    has: (key) => blob.has!(key),
    list: () => blob.list!(),
    urlOf: (key) => `file:///${key}`,
  };
}

async function open(phone: Phone, files: AccountFiles, url: string) {
  cleanups.push(() => phone.dispose());
  await phone.kv.set(
    `lydie.session:${url}`,
    JSON.stringify({ token: "token", user: { id: "u1", email: "maya@example.com", name: "Maya" } }),
  );
  const session = phone.launch();
  await session.load();
  return { session, hosted: await phone.openWorkspace(session, workspaceId, files) };
}

const photo = (text: string) => ({
  name: `${text}.jpg`,
  contentType: "image/jpeg",
  data: new TextEncoder().encode(text),
});

test("a photo on a page made offline goes up after the page, also when the app was ended in between", async () => {
  const server = startServer();
  const files = accountFiles();
  const phone = createPhone(server.url);
  const { hosted, session } = await open(phone, files, server.url);
  phone.online = false;
  await hosted.start();
  const { id } = await hosted.runtime.execute("doc.create", { workspaceId, title: "Trip" });
  const { filename } = await hosted.photos!.add({ documentId: id, ...photo("sea") });
  await until(() => hosted.status.get().state === "offline", "the phone to notice");
  await until(() => hosted.status.get().pendingUploads === 1, "the photo to be counted");
  expect(
    await signOut({
      session,
      kv: phone.kv,
      copies: phone.copies,
      open: hosted,
      leave: async () => {},
    }).catch((error: unknown) => error),
  ).toBeInstanceOf(UnsentChangesError);

  const again = phone.kill();
  again.online = true;
  const next = await open(again, files, server.url);
  const image = { documentId: id, src: filename };
  expect(await next.hosted.resolveImage(image)).toMatchObject({ kind: "url" });
  expect(server.log).toEqual([]);
  await next.hosted.start();
  await until(() => next.hosted.status.get().pendingUploads === 0, "the upload");
  expect(server.stored).toEqual(["sea"]);
  expect(server.log).toEqual(["doc.create", "attachment.create", "prepare"]);
}, 60_000);

test("a refused photo says why until it is sent again, also after a restart, and keeps showing here", async () => {
  const server = startServer();
  server.refuse = "This workspace is full";
  const files = accountFiles();
  const phone = createPhone(server.url);
  const { hosted } = await open(phone, files, server.url);
  await hosted.start();
  const { id } = await hosted.runtime.execute("doc.create", { workspaceId, title: "Trip" });
  const { filename } = await hosted.photos!.add({ documentId: id, ...photo("sea") });
  await until(() => hosted.photos!.refused.get().length > 0, "the refusal");

  const again = phone.kill();
  again.online = true;
  const next = (await open(again, files, server.url)).hosted;
  const [refused] = await until(async () => {
    const list = next.photos!.refused.get();
    return list.length > 0 ? list : null;
  }, "the refusal after a restart");
  expect(refused).toMatchObject({ documentId: id, filename, reason: "This workspace is full" });
  const shown = await next.resolveImage({ documentId: id, src: filename });
  expect(shown).toMatchObject({ kind: "url" });

  server.refuse = null;
  await next.start();
  await next.photos!.retry(refused!.id);
  await until(() => server.stored.length > 0, "the second try");
  await until(() => next.photos!.refused.get().length === 0, "the refusal to go");
  expect(server.stored).toEqual(["sea"]);
}, 60_000);

test("an image of a hosted page is found by its name as Markdown writes it, and with its width", async () => {
  const sent = { id: uuid(), documentId: null, filename: "My photo.png" };
  const asked: string[] = [];
  const resolve = createImageResolver({
    workspaceId,
    store: { query: async () => [sent], db: { onChange: () => () => {} } } as unknown as Store,
    api: {
      get: async (path: string) => {
        asked.push(path);
        return { url: "https://files.test/1", expiresAt: "2999-01-01T00:00:00.000Z" };
      },
    } as unknown as ApiClient,
  });
  for (const src of [
    "My photo.png",
    "My%20photo.png",
    "files/my photo.png",
    "My photo.png|right|300",
  ])
    expect(await resolve({ documentId: uuid(), src })).toEqual({
      kind: "url",
      url: "https://files.test/1",
    });
  expect(asked).toEqual([`/v1/attachments/${sent.id}/download-url`]);
  expect(await resolve({ documentId: uuid(), src: "Other.png" })).toEqual({ kind: "missing" });
});
