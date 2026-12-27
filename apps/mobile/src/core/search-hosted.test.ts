import { afterEach, expect, test } from "bun:test";

import { uuid } from "@lydie/runtime";
import type { YjsStore } from "@lydie/store";
import * as Y from "yjs";

import { assembleCore } from "./core-host";
import type { Core } from "./core-host";
import { createPhone, until } from "./hosted-test-utils";
import type { Phone } from "./hosted-test-utils";
import { searchHosted } from "./search-hosted";
import type { HostedSearch } from "./search-hosted";
import { createTextIndex } from "./search-hosted-index";

const NOWHERE = "http://127.0.0.1:9";
const workspaceId = uuid();

const phones: Phone[] = [];
afterEach(async () => {
  for (const phone of phones.splice(0)) await phone.dispose();
});

async function signedInOffline() {
  const phone = createPhone(NOWHERE);
  phones.push(phone);
  await phone.kv.set(
    `lydie.session:${NOWHERE}`,
    JSON.stringify({ token: "token", user: { id: "u1", email: "maya@example.com", name: "Maya" } }),
  );
  const session = phone.launch();
  await session.load();
  const hosted = await phone.openWorkspace(session, workspaceId);
  const core = await assembleCore(hosted, hosted);
  const page = async (title: string) =>
    (await core.runtime.ops.doc.create({ workspaceId, title })).id;
  return { hosted, core, page };
}

function copyOf(...paragraphs: string[]): Uint8Array {
  const doc = new Y.Doc();
  doc.getXmlFragment("default").insert(
    0,
    paragraphs.map((text) => {
      const element = new Y.XmlElement("paragraph");
      element.insert(0, [new Y.XmlText(text)]);
      return element;
    }),
  );
  return Y.encodeStateAsUpdate(doc);
}

function answers(core: Core, search: (signal?: AbortSignal) => Promise<unknown>): Core {
  const hosted = { ...core.hosted!, search: (_: string, __: number, s?: AbortSignal) => search(s) };
  return { ...core, hosted: hosted as Core["hosted"] };
}
const hit = (id: string, title: string) => ({ id, title, snippet: "in <mark>it</mark>", score: 1 });

test("offline, a page's text is found from its stored copy, and is not once that is forgotten", async () => {
  const { hosted, core, page } = await signedInOffline();
  const id = await page("Groceries");
  const { store } = hosted;
  const { createPageTexts } = await import("@lydie/store");
  const index = createTextIndex({
    yjs: store.yjs,
    texts: createPageTexts(store.db),
    settledMs: 5,
    pauseMs: 1,
  });
  const found = async () => (await hosted.searchHere("rhubarb", 10)).map((page) => page.snippet);
  await index.storage.append(id, copyOf("Buy oats", "Then rhubarb for the pie"));
  await until(async () => (await found()).length > 0, "the page's text", 2_000);
  expect(await found()).toEqual(["Buy oats\n\nThen <mark>rhubarb</mark> for the pie"]);
  await index.storage.clear(id);
  expect(await found()).toEqual([]);

  // A copy from before there was an index.
  await store.yjs.append(id, copyOf("Older rhubarb"));
  await index.catchUp();
  await until(async () => (await found()).length > 0, "the copy that was here", 2_000);
  await index.close();
  await core.close();
});

test("a page forgotten while its text is being read stays forgotten", async () => {
  const { hosted, core, page } = await signedInOffline();
  const id = await page("Secret");
  const { store } = hosted;
  const { createPageTexts } = await import("@lydie/store");
  let reading = () => {};
  const started = new Promise<void>((resolve) => (reading = resolve));
  const yjs: YjsStore = {
    ...store.yjs,
    async load(asked) {
      const updates = await store.yjs.load(asked);
      reading();
      await new Promise((resolve) => setTimeout(resolve, 30));
      return updates;
    },
  };
  const index = createTextIndex({
    yjs,
    texts: createPageTexts(store.db),
    settledMs: 1,
    pauseMs: 1,
  });
  await index.storage.append(id, copyOf("the password"));
  await started;
  await index.storage.clear(id);
  await index.close();
  expect(await hosted.searchHere("password", 10)).toEqual([]);
  await core.close();
});

test("what the server adds goes under the rows that show, which do not change", async () => {
  const { core, page } = await signedInOffline();
  const here = await page("Rhubarb pie");
  const far = uuid();
  const seen: HostedSearch[] = [];
  const asking = answers(core, async () => [hit(far, "Desserts"), hit(here, "Rhubarb pie")]);
  await searchHosted(asking, "rhubarb", new AbortController().signal, (f) => seen.push(f), 1);
  expect(seen.map(({ pages, isDone }) => [pages.map((p) => p.id), isDone])).toEqual([
    [[here], false],
    [[here, far], false],
    [[here, far], true],
  ]);
  expect(seen.at(-1)!.pages[0]).toEqual(seen[0]!.pages[0]!);
  await core.close();
});

test("typing on asks the server once, for the last words, and gives up the request before", async () => {
  const { core, page } = await signedInOffline();
  await page("Rhubarb pie");
  let asked = 0;
  let given = 0;
  const asking = answers(core, (signal) => {
    asked++;
    signal?.addEventListener("abort", () => given++);
    return new Promise((resolve) => setTimeout(() => resolve([]), 200));
  });
  const heard: string[] = [];
  const type = (text: string, delayMs: number) => {
    const controller = new AbortController();
    const done = searchHosted(asking, text, controller.signal, (f) => heard.push(f.text), delayMs);
    return { stop: () => controller.abort(), done };
  };
  // Before even the titles were read.
  const none = type("r", 60_000);
  none.stop();
  await none.done;
  const first = type("rh", 60_000);
  await until(() => heard.includes("rh"), "the titles", 2_000);
  first.stop();
  await first.done;
  expect(asked).toBe(0);
  const second = type("rhu", 1);
  await until(() => asked === 1, "the request", 2_000);
  second.stop();
  expect(given).toBe(1);
  const before = heard.length;
  await second.done;
  expect(heard).toHaveLength(before);
  await core.close();
});
