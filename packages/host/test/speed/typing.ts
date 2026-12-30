// Someone types in a page: what each save costs the core. The editor has a context of its own, on the main
// thread, and is no part of the time.
import { schema } from "@lydie/markdown";
import { createHost } from "@lydie/plume";
import { lydiePreset } from "@lydie/plume-lydie";
import { createLiveCache, queries } from "@lydie/store";
import type { Store } from "@lydie/store";
import { createCollab } from "@lydie/sync";
import { openHostedBody } from "@lydie/sync/pages";
import type { Replica, ReplicaAnswer } from "@lydie/sync/pages";
import * as Y from "yjs";

import { createRandom, sentence } from "../../../../scripts/seed/text.ts";
import { openLocalText } from "../../src/editor/local-text.ts";
import type { LocalView } from "../../src/editor/local-text.ts";
import { createHostedEngine } from "../../src/engine/hosted.ts";
import { openLocalWorkspace } from "../../src/local-workspace.ts";
import { createMeter } from "./measure.ts";
import type { Clock, Meter, Results } from "./measure.ts";

// A page as people write one: paragraphs, with a heading, a list and a link among them.
export function textOf(paragraphs: number): string {
  const random = createRandom(11);
  return Array.from({ length: paragraphs }, (_, i) => {
    if (i % 25 === 0) return `## ${random.words(3)}`;
    if (i % 25 === 12) return `- ${sentence(random, 8)}\n- ${sentence(random, 8)}`;
    if (i % 25 === 18) return `See [[${random.words(2)}]]. ${sentence(random, 12)}`;
    return `${sentence(random, 14)} ${sentence(random, 14)}`;
  })
    .join("\n\n")
    .concat("\n");
}

type Opened = { id: number; rev: number; blocks: { key: string; text: string }[] };

// An engine as the native view has it, typed in at the end of the block in the middle.
function typist<A extends { rev: number }>(
  engine: { dispatch(id: number, intent: string): string },
  { id, rev, blocks }: Opened,
) {
  const { key, text } = blocks[Math.floor(blocks.length / 2)]!;
  let offset = text.length;
  return (letter: string): A => {
    const at = { block: key, offset: offset++ };
    const intent = { type: "edit", from: at, to: at, text: letter, applied: true, rev };
    const answer = JSON.parse(engine.dispatch(id, JSON.stringify(intent))) as A;
    ({ rev } = answer);
    return answer;
  };
}

const until = async (check: () => boolean) => {
  const deadline = performance.now() + 120_000;
  while (!check()) {
    if (performance.now() > deadline) throw new Error("The page never opened");
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

export type TypedPage = {
  // Types letters in the editor.
  type(letters: string): void;
  // Gives the core what was typed; resolves when it is stored.
  save(): Promise<void>;
  close(): Promise<void>;
};

// A page of a workspace on this phone (`store` is a "local" one).
export async function openLocalPage(store: Store, paragraphs: number): Promise<TypedPage> {
  const { runtime, workspaceId } = await openLocalWorkspace(store);
  const live = createLiveCache(store);
  const markdown = textOf(paragraphs);
  const { id } = await runtime.execute("doc.create", { workspaceId, title: "Page", markdown });
  const engine = createHost({ schema, preset: lydiePreset(schema, { mac: true }) });
  let opened: Opened | null = null;
  const view: LocalView = {
    async load(json) {
      if (opened) throw new Error("A save came back to the editor as someone else's text");
      opened = JSON.parse(engine.open(`{"mac":true,"doc":${json}}`)) as Opened;
      return { loaded: true, changes: null };
    },
    flush: async () => null,
    document: async () => {
      throw new Error("The whole page was asked for");
    },
    close: async () => {},
  };
  const failed: string[] = [];
  const text = openLocalText({ store, runtime, live, hosted: null } as never, id, view, {
    onChange() {},
    onError: (message) => failed.push(message),
  });
  await until(() => text.state().shown || failed.length > 0);
  const press = typist(engine, opened!);
  return {
    type: (letters) => [...letters].forEach(press),
    async save() {
      text.changed(engine.changes(opened!.id));
      await text.leaves("covered");
      if (failed.length > 0) throw new Error(failed[0]);
    },
    async close() {
      const [doc] = await store.query(queries.getDoc(id));
      await text.leaves("removed");
      live.close();
      if (doc!.body!.markdown === markdown) throw new Error("Nothing that was typed is stored");
    },
  };
}

// A shared page, of a "synced" store, without a connection.
export async function openSharedPage(store: Store, paragraphs: number): Promise<TypedPage> {
  const id = crypto.randomUUID();
  const page = new Y.Doc();
  const blocks = textOf(paragraphs)
    .trimEnd()
    .split("\n\n")
    .map((words) => {
      const element = new Y.XmlElement("paragraph");
      element.insert(0, [new Y.XmlText(words)]);
      return element;
    });
  page.getXmlFragment("default").insert(0, blocks);
  await store.yjs.replace(id, Y.encodeStateAsUpdate(page));
  const collab = createCollab({
    token: () => Promise.reject(new Error("No connection")),
    persistence: store.yjs,
    gate: () => new Promise(() => {}),
  });
  const body = openHostedBody({
    documentId: id,
    collab,
    store,
    user: { name: "Ana", color: "#0090ff" },
  });
  await until(() => body.status.get().kind === "ready");
  const engine = createHostedEngine();
  let opened: Opened | null = null;
  const at = () => opened!.id;
  const answer = (json: string) => JSON.parse(json) as ReplicaAnswer;
  const replica: Replica = {
    async open(config) {
      const json = engine.openYjs(JSON.stringify({ mac: true, focused: true, ...config }));
      opened = JSON.parse(json) as Opened;
      return answer(json);
    },
    applyUpdates: async (updates) => answer(engine.applyUpdates(at(), JSON.stringify(updates))),
    applyAwareness: async (update) => answer(engine.applyAwareness(at(), update)),
    tick: async () => answer(engine.tick(at())),
    stateVector: async () => engine.stateVector(at()),
    state: async (vector) => engine.state(at(), vector),
    close: async () => answer(engine.close(at())),
  };
  const view = body.attach(replica);
  await until(() => opened !== null);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const press = typist<Opened & ReplicaAnswer>(engine, opened!);
  let typed: string[] = [];
  return {
    type: (letters) => typed.push(...[...letters].map((letter) => JSON.stringify(press(letter)))),
    async save() {
      // The core hears of each letter as it is typed, and stores them together.
      for (const json of typed.splice(0)) view.received(answer(json));
      await collab.flush();
    },
    async close() {
      const stored = await store.yjs.load(id);
      await view.detach();
      await body.close();
      await collab.close();
      page.destroy();
      if (stored.length < 2) throw new Error("Nothing that was typed is stored");
    },
  };
}

const SAVES = 5;
// What is typed in the second between two saves.
const WORD = " and so";

export async function measureTyping(options: {
  clock: Clock;
  open(mode: "local" | "synced", heard: Meter["heard"]): Promise<Store>;
  results: Results;
  only: string;
  sizes?: readonly number[];
}): Promise<void> {
  const { clock, results, only } = options;
  const meter = createMeter(clock);
  for (const paragraphs of options.sizes ?? [20, 500, 5_000])
    for (const [kind, mode, openPage] of [
      ["page", "local", openLocalPage],
      ["shared page", "synced", openSharedPage],
    ] as const) {
      const name = `type: a save, ${kind} of ${paragraphs} paragraphs`;
      if (!name.includes(only)) continue;
      const store = await options.open(mode, meter.heard);
      const page = await openPage(store, paragraphs);
      // The first save makes what the next ones find.
      for (let save = 0; save <= SAVES; save++) {
        page.type(WORD);
        const work = await meter.work(() => page.save());
        if (save > 0) results.add(name, work);
      }
      await page.close();
      await store.close();
    }
}
