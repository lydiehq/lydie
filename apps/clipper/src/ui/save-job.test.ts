import { afterEach, describe, expect, test } from "bun:test";

import { ConnectError } from "../auth/oauth.ts";
import type { Clip } from "../clip/build.ts";
import type { Connection } from "../connections.ts";
import type { Saved } from "../save.ts";
import { createSaver, runSave, saveFailure, saveKey } from "./save-job.ts";
import type { SaveMessage, SaveRecord } from "./save-job.ts";

const URL_A = "https://example.com/a";
const clip: Clip = {
  type: "article",
  title: "A read",
  markdown: "Text\n",
  url: URL_A,
  properties: {},
};
const SAVED: Saved = { where: "Inbox in Studio", link: "https://app.example.test/d1" };

const studio: Connection = {
  id: "https://api.example.test#ws1",
  apiUrl: "https://api.example.test",
  workspace: { id: "ws1", name: "Studio", url: "https://app.example.test/w/studio" },
  auth: {
    kind: "oauth",
    clientId: "c",
    tokenEndpoint: "https://api.example.test/oauth/token",
    accessToken: "at1",
    refreshToken: "rt1",
    expiresAt: Number.MAX_SAFE_INTEGER,
  },
};

const message = (id: string, url = URL_A): SaveMessage => ({
  type: "lydie-clipper/save",
  id,
  tabId: 7,
  url,
  destination: { kind: "cloud", id: studio.id },
  clip,
});

function memoryStore(initial: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = structuredClone(initial);
  return {
    data,
    get: async (key: string) => structuredClone(data[key]),
    set: async (key: string, value: unknown) => void (data[key] = structuredClone(value)),
    remove: async (key: string) => void delete data[key],
    all: async () => structuredClone(data),
  };
}

// A saver whose saves end when the test says so.
function setup(initial: Record<string, unknown> = {}) {
  const store = memoryStore(initial);
  const runs: {
    id: string;
    pageId: string;
    progress: (done: number, total: number) => void;
    finish: (saved: Saved) => void;
    fail: (error: unknown) => void;
  }[] = [];
  const failed: string[] = [];
  const saver = createSaver({
    store,
    run: ({ id }, progress, pageId) =>
      new Promise((finish, fail) => void runs.push({ id, pageId, progress, finish, fail })),
    failure: async (error) => ({ kind: "failed", message: (error as Error).message }),
    onFailed: async (record) => void failed.push(record.id),
  });
  return { store, runs, saver, failed };
}

describe("a tab's save", () => {
  test("sends one clip with one page id until it is known to have arrived", async () => {
    const { runs, saver } = setup();
    const save = async (n: number, sent: SaveMessage, end: "lost" | "saved") => {
      const { finished } = saver.start(sent);
      while (runs.length < n) await Bun.sleep(0);
      if (end === "lost") runs[n - 1]!.fail(new Error("Lydie could not be reached."));
      else runs[n - 1]!.finish(SAVED);
      await finished;
      return runs[n - 1]!.pageId;
    };
    const first = await save(1, message("s1"), "lost");
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await save(2, message("s2"), "lost")).toBe(first);
    const renamed = { ...message("s3"), clip: { ...clip, title: "Another title" } };
    expect(await save(3, renamed, "lost")).not.toBe(first);
    const again = await save(4, message("s4"), "saved");
    // Saved on purpose once more: a page of its own.
    expect(await save(5, message("s5"), "saved")).not.toBe(again);
  });

  test("a popup opened later finds how far it is, then where it went", async () => {
    const { runs, saver } = setup();
    const { accepted, finished } = saver.start(message("s1"));
    await accepted;
    runs[0]!.progress(1, 5);
    let found = await saver.state(7, URL_A);
    for (let i = 0; i < 100 && !(found?.state as { copying?: unknown }).copying; i++) {
      await Bun.sleep(1);
      found = await saver.state(7, URL_A);
    }
    expect(found).toMatchObject({
      title: "A read",
      state: { kind: "saving", copying: { done: 1, total: 5 } },
    });
    runs[0]!.finish(SAVED);
    await finished;
    expect((await saver.state(7, URL_A))?.state).toEqual({ kind: "saved", saved: SAVED });
    // The tab shows another page by then.
    expect(await saver.state(7, "https://example.com/b")).toBeNull();
  });

  test("asked twice, the page is saved once", async () => {
    const { runs, saver } = setup();
    await saver.start(message("s1")).accepted;
    const again = saver.start(message("s2"));
    expect((await again.accepted).id).toBe("s1");
    expect(runs.map((r) => r.id)).toEqual(["s1"]);
    runs[0]!.finish(SAVED);
    await again.finished;
  });

  test("a slower save of the tab's previous page leaves the new page's alone", async () => {
    const { runs, saver } = setup();
    const first = saver.start(message("s1"));
    await first.accepted;
    const second = saver.start(message("s2", "https://example.com/b"));
    await second.accepted;
    runs[0]!.finish(SAVED);
    await first.finished;
    expect(await saver.state(7, "https://example.com/b")).toMatchObject({
      id: "s2",
      state: { kind: "saving" },
    });
    runs[1]!.finish(SAVED);
    await second.finished;
  });

  test("a failure is kept, and the page can be saved again", async () => {
    const { runs, saver, failed } = setup();
    const first = saver.start(message("s1"));
    await first.accepted;
    runs[0]!.fail(new Error("Too large"));
    await first.finished;
    expect((await saver.state(7, URL_A))?.state).toEqual({ kind: "failed", message: "Too large" });
    expect(failed).toEqual(["s1"]);
    const second = saver.start(message("s2"));
    expect((await second.accepted).id).toBe("s2");
    runs[1]!.finish(SAVED);
    await second.finished;
  });

  test("a save cut off with the worker says so instead of saving forever", async () => {
    const record: SaveRecord = {
      id: "s0",
      tabId: 7,
      url: URL_A,
      title: "A read",
      type: "article",
      state: { kind: "saving" },
    };
    const { saver } = setup({ [saveKey(7)]: record, "connectFailure:popup": "Other" });
    const found = await saver.state(7, URL_A);
    expect(found?.state).toMatchObject({ kind: "failed" });
  });
});

test("a signed-out workspace is named", async () => {
  const store = memoryStore({ connections: [studio] });
  const failure = await saveFailure(
    new ConnectError("revoked", "Signed out"),
    message("s1"),
    store,
  );
  expect(failure).toEqual({
    kind: "failed",
    message: "Studio needs to be connected again.",
    reconnect: { apiUrl: studio.apiUrl },
  });
});

test("a save that failed remembers the person chose the inbox", async () => {
  const { runs, saver } = setup();
  const { accepted, finished } = saver.start({
    ...message("s1"),
    destination: { kind: "cloud", id: studio.id, useInbox: true },
  });
  await accepted;
  runs[0]!.fail(new Error("Offline"));
  await finished;
  expect(await saver.state(7, URL_A)).toMatchObject({ useInbox: true, state: { kind: "failed" } });
});

function fakeChrome(local: ReturnType<typeof memoryStore>) {
  (globalThis as { chrome?: unknown }).chrome = {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: await local.get(key) }),
        set: async (values: Record<string, unknown>) => void Object.assign(local.data, values),
        remove: local.remove,
      },
    },
  };
}

describe("saving", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
    delete (globalThis as { chrome?: unknown }).chrome;
  });

  test("says which collection took it, and keeps it in the inbox when asked", async () => {
    fakeChrome(memoryStore({ connections: [studio] }));
    globalThis.fetch = (async (_input: string, init?: RequestInit) => {
      const { route } = JSON.parse(init?.body as string) as { route?: boolean };
      const title = route === false ? "Inbox" : "Recipes";
      return Response.json({
        inboxId: "i",
        documentId: "d1",
        created: true,
        destination: { id: "i", title },
      });
    }) as unknown as typeof fetch;
    expect((await runSave(message("s1"), () => {})).where).toBe("Recipes in Studio");
    const kept: SaveMessage = {
      ...message("s2"),
      destination: { kind: "cloud", id: studio.id, useInbox: true },
    };
    expect((await runSave(kept, () => {})).where).toBe("Inbox in Studio");
  });

  test("a token refused while copying images is refreshed, and the image kept", async () => {
    const local = memoryStore({ connections: [studio] });
    fakeChrome(local);
    const captures: { markdown: string; attachments?: unknown[] }[] = [];
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      const { pathname } = new URL(input);
      if (pathname === "/pic.png") {
        return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
          headers: { "content-type": "image/png" },
        });
      }
      if (pathname === "/oauth/token") {
        return Response.json({
          access_token: "at2",
          refresh_token: "rt2",
          expires_in: 3600,
          workspace: studio.workspace,
        });
      }
      if (new Headers(init?.headers).get("Authorization") !== "Bearer at2") {
        return Response.json({ error: { message: "no" } }, { status: 401 });
      }
      if (pathname.endsWith("/inbox/uploads")) return Response.json({ upload: null });
      captures.push(JSON.parse(init?.body as string));
      return Response.json({ inboxId: "i", documentId: "d1", created: true });
    }) as unknown as typeof fetch;

    const withImage = { ...clip, markdown: "![](https://example.com/pic.png)\n" };
    const saved = await runSave({ ...message("s1"), clip: withImage }, () => {});
    expect(saved.where).toBe("Inbox in Studio");
    expect(captures).toHaveLength(1);
    expect(captures[0]).toMatchObject({
      markdown: "![[pic.png]]\n",
      attachments: [{ filename: "pic.png" }],
    });
    expect(local.data.connections).toMatchObject([{ auth: { refreshToken: "rt2" } }]);
  });
});
