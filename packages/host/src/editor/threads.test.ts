import { afterEach, expect, test } from "bun:test";

import type { ThreadAnchor } from "@lydie/contract";
import { uuid } from "@lydie/runtime";
import { queries } from "@lydie/store";
import * as Y from "yjs";

import { createPhone } from "../../test/phone.ts";
import type { Phone } from "../../test/phone.ts";
import { assembleCore } from "../core-host.ts";
import { createHostedEngine } from "../engine/hosted.ts";
import {
  authorName,
  commentDecorations,
  COMMENTS_GROUP,
  followPassages,
  mayDelete,
  pageThreads,
  startThread,
  threadAccess,
} from "./threads.ts";

const NOWHERE = "http://127.0.0.1:9";
const phones: Phone[] = [];
afterEach(async () => {
  for (const phone of phones.splice(0)) await phone.dispose();
});

async function hostedPage() {
  const phone = createPhone(NOWHERE);
  phones.push(phone);
  await phone.kv.set(
    `lydie.session:${NOWHERE}`,
    JSON.stringify({ token: "token", user: { id: "u1", email: "maya@example.com", name: "Maya" } }),
  );
  const session = phone.launch();
  await session.load();
  const workspaceId = uuid();
  const hosted = await phone.openWorkspace(session, workspaceId);
  const core = await assembleCore(hosted, hosted);
  const { id } = await core.runtime.ops.doc.create({ workspaceId, title: "Plan" });
  const threads = async () => pageThreads(await core.store.query(queries.threads(id)));
  return { core, id, threads };
}

// The engine of the native view with these paragraphs, as it is asked over the bridge.
function engineWith(...paragraphs: string[]) {
  const doc = new Y.Doc();
  doc.getXmlFragment("default").insert(
    0,
    paragraphs.map((text) => {
      const element = new Y.XmlElement("paragraph");
      element.insert(0, [new Y.XmlText(text)]);
      return element;
    }),
  );
  const engine = createHostedEngine();
  const state = Y.encodeStateAsUpdate(doc).toBase64();
  const opened = JSON.parse(engine.openYjs(JSON.stringify({ state, mac: true })));
  const { id, blocks } = opened as { id: number; blocks: { key: string }[] };
  const passage = (block: number, from: number, to: number) => {
    const at = (offset: number) => ({ block: blocks[block]!.key, offset });
    return JSON.parse(
      engine.quote(id, JSON.stringify({ anchor: at(from), head: at(to) })),
    ) as ThreadAnchor;
  };
  type Shown = { decorations?: { id: string; group: string; from: number; to: number }[] };
  return {
    engine,
    id,
    passage,
    marked: () =>
      (JSON.parse(engine.snapshot(id)) as { blocks: Shown[] }).blocks.map((block) =>
        (block.decorations ?? [])
          .filter(({ group }) => group === COMMENTS_GROUP)
          .map(({ id: thread, from, to }) => [thread, from, to]),
      ),
  };
}

test("a comment on the second of two equal passages is marked there, and one whose passage is gone is named", async () => {
  const { core, id, threads } = await hostedPage();
  const {
    engine,
    id: session,
    passage,
    marked,
  } = engineWith("Ship it on Friday", "Then Friday off");
  const made = await startThread(core, id, "Which one?", passage(1, 5, 11));
  const lost = await startThread(core, id, "Old", { quote: "Monday", prefix: "", suffix: "" });
  await startThread(core, id, "About the page", null);
  const decorations = commentDecorations(await threads(), made.id);
  const answer = JSON.parse(engine.decorate(session, COMMENTS_GROUP, JSON.stringify(decorations)));
  expect(marked()).toEqual([[], [[made.id, 5, 11]]]);
  expect((answer as { unplaced?: string[] }).unplaced).toEqual([lost.id]);
  await core.close();
});

test("a resolved comment leaves the text and the open ones; a deleted reply leaves its thread", async () => {
  const { core, id, threads } = await hostedPage();
  const { ops } = core.runtime;
  const made = await startThread(core, id, "Really?", { quote: "Friday", prefix: "", suffix: "" });
  const reply = uuid();
  await ops.thread.reply({ threadId: made.id, body: "Yes", id: reply });
  expect((await threads()).open[0]!.replies.map(({ body }) => body)).toEqual(["Yes"]);
  await ops.thread.delete({ id: reply });
  expect((await threads()).open[0]!.replies).toEqual([]);
  await ops.thread.resolve({ id: made.id });
  const now = await threads();
  expect([now.open.length, now.resolved.length]).toEqual([0, 1]);
  expect(commentDecorations(now, null)).toEqual([]);
  // Everything goes to the server as it was done here.
  expect((await core.store.oplog.list()).map(({ operation }) => operation)).toEqual([
    "doc.create",
    "thread.create",
    "thread.reply",
    "thread.delete",
    "thread.resolve",
  ]);
  await core.close();
});

test("an edited passage takes its comment along, and only when it reads differently", async () => {
  const { core, id, threads } = await hostedPage();
  const made = await startThread(core, id, "Hm", { quote: "Friday", prefix: "on ", suffix: "" });
  const sent = async () => (await core.store.oplog.list()).length;
  const before = await sent();
  await followPassages(core, await threads(), [
    { id: made.id, quote: "Friday", prefix: "by ", suffix: "" },
    { id: uuid(), quote: "Someone else's", prefix: "", suffix: "" },
  ]);
  expect(await sent()).toBe(before);
  await followPassages(core, await threads(), [
    { id: made.id, quote: "Fri-day", prefix: "on ", suffix: "" },
  ]);
  expect((await threads()).open[0]!.anchor?.quote).toBe("Fri-day");
  await core.close();
});

test("who may do what follows the page's access", () => {
  expect(threadAccess("view")).toEqual({ comment: false, moderate: false });
  expect(threadAccess("comment")).toEqual({ comment: true, moderate: false });
  expect(threadAccess("edit")).toEqual({ comment: true, moderate: true });
  expect(threadAccess(undefined)).toEqual({ comment: true, moderate: true });
  const theirs = { createdBy: "u2" };
  const mine = { createdBy: "agent:claude-code:s1:u1" };
  expect(mayDelete(theirs, threadAccess("comment"), "u1")).toBe(false);
  expect(mayDelete(mine, threadAccess("comment"), "u1")).toBe(true);
  expect(mayDelete(mine, threadAccess("view"), "u1")).toBe(false);
  const names = new Map([["u2", "Ben"]]);
  const authors = ["u1", "u2", "agent:claude-code:s1:u2", "system:x", null];
  expect(authors.map((ref) => authorName(ref, names, "u1"))).toEqual([
    "You",
    "Ben",
    "Claude Code, for Ben",
    "Lydie",
    "Someone",
  ]);
});
