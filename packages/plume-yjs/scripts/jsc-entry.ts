// Runs in a bare JavaScriptCore (scripts/jsc.ts): nothing here but the language, `print` and
// `preciseTime`. This file imports yjs itself, so the globals come first here too.
import "../src/globals";

import { hostedSchema as schema } from "@lydie/markdown/hosted-schema";
import { createHost, lydiePreset } from "@lydie/plume";
import { htmlClipboard } from "@lydie/plume/html";
import type { Node as PMNode, Schema } from "prosemirror-model";
import * as Y from "yjs";

import { decodeBase64, encodeBase64 } from "../src/base64";
import { createCollabHost } from "../src/host";
import { updateYFragment } from "../src/y-tiptap/lib/utils/reconciliation/updateYFragment";
import { editFragment, editView, Embedder, randomizer } from "../test/exchange";

declare const print: (line: string) => void;
declare const preciseTime: () => number;

type PageJSON = { type: string; content?: unknown[] };
const root = globalThis as unknown as { arguments: string[]; PAGE: PageJSON };

const preset = {
  ...lydiePreset(schema, { mac: true, tables: "grid", fold: "editor" }),
  ...htmlClipboard(schema),
};
const own = { schema: schema as Schema, preset };

function page(doc: PMNode) {
  const app = new Y.Doc();
  app.transact(() =>
    updateYFragment(app, app.getXmlFragment("default"), doc, {
      mapping: new Map(),
      isOMark: new Map(),
    }),
  );
  return app;
}

function exchange() {
  for (let seed = 1; seed <= 4; seed++) {
    const app = page(schema.nodeFromJSON(root.PAGE));
    const user = { name: "Lars", color: "#336699" };
    const engine = new Embedder(createCollabHost(own), app, { user, focused: true });
    if (engine.opened.reason) throw new Error(engine.opened.reason);
    const random = randomizer(seed);
    let said = 0;
    engine.onAwareness = () => said++;
    for (let step = 0; step < 400; step++) {
      // Apart for a while now and then: both sides' edits then arrive as a batch.
      if (step % 100 === 60) engine.online = false;
      if (step % 100 === 90) {
        engine.online = true;
        engine.flush();
      }
      if (random(10) < 7) editView(engine.view, random);
      else app.transact(() => editFragment(app.getXmlFragment("default"), random));
      const wrong = engine.differences();
      if (wrong) throw new Error(`seed ${seed} step ${step}: ${wrong} differ`);
    }
    if (!said) throw new Error("no presence went out");
    // Half an emoji must not stop the document (encodeURIComponent throws on one).
    const at = { block: engine.view.blocks.find((block) => block.kind === "text")!.key, offset: 0 };
    engine.view.send({ type: "edit", from: at, to: at, text: "\ud83d", applied: false });
    const { host, id } = engine;
    const copy = new Y.Doc();
    Y.applyUpdate(copy, decodeBase64(host.state(id)));
    if (!JSON.stringify(copy.getXmlFragment("default").toJSON()).includes("\ufffd"))
      throw new Error("a lone surrogate did not become U+FFFD");
    host.tick(id, Date.now() + 20_000);
    host.copy(id);
    host.close(id);
  }
  // What the host leaves alone is left alone here too.
  const app = page(schema.nodeFromJSON({ type: "doc", content: [{ type: "paragraph" }] }));
  const unknown = new Y.XmlElement("kanban");
  app.getXmlFragment("default").insert(0, [unknown]);
  const engine = new Embedder(createCollabHost(own), app);
  if (engine.opened.editable || !/kanban/.test(engine.opened.reason ?? ""))
    throw new Error("a page with an unknown block opened for editing");
  print("4 pages, 400 edits each, both ways and in batches");
}

function noRandom() {
  const host = createCollabHost(own);
  for (const call of ["openYjs", "checkYjs"] as const) {
    try {
      host[call]("{}");
    } catch (error) {
      if (!/getRandomValues is missing/.test(String(error))) throw error;
      print(String(error));
      continue;
    }
    throw new Error(`${call} went on without randomness`);
  }
  // Pages that need none still open.
  const opened = JSON.parse(host.open("{}")) as { id: number };
  host.dispatch(opened.id, JSON.stringify({ type: "split" }));
  // Provided later is provided.
  (globalThis as { crypto?: unknown }).crypto = {
    getRandomValues(array: Uint32Array) {
      return array.fill(7);
    },
  };
  host.openYjs("{}");
}

function measure(name: string, times: number, run: (index: number) => void) {
  const samples: number[] = [];
  for (let index = 0; index < times; index++) {
    const start = preciseTime();
    run(index);
    samples.push((preciseTime() - start) * 1000);
  }
  samples.sort((a, b) => a - b);
  const at = (share: number) => samples[Math.min(times - 1, Math.floor(times * share))]!.toFixed(2);
  print(`${name.padEnd(50)} median ${at(0.5).padStart(7)} ms   p95 ${at(0.95).padStart(7)} ms`);
}

function bench() {
  const n = schema.nodes;
  const sentence = "The quick brown fox jumps over the lazy dog and keeps on running. ";
  const blocks = Array.from({ length: 5000 }, (_, index) =>
    n.paragraph.create(null, schema.text(sentence + String(index))),
  );
  const doc = n.doc.create(null, blocks);
  const app = page(doc);
  const state = encodeBase64(Y.encodeStateAsUpdate(app));
  const v2 = encodeBase64(Y.encodeStateAsUpdateV2(app));
  print(
    `5,000 paragraphs: ${(state.length / 1024).toFixed(0)} KB of base64 (V2: ${(v2.length / 1024).toFixed(0)} KB)`,
  );
  const plain = createHost(own);
  const host = createCollabHost(own);
  const json = JSON.stringify({ doc: doc.toJSON(), mac: true });
  const config = JSON.stringify({ state, mac: true });
  const configV2 = JSON.stringify({ state: v2, version: 2, mac: true });
  measure("open, plain host", 7, () =>
    plain.close((JSON.parse(plain.open(json)) as { id: number }).id),
  );
  measure("open, collab host", 7, () =>
    host.close((JSON.parse(host.openYjs(config)) as { id: number }).id),
  );
  measure("open, collab host, V2 state", 7, () =>
    host.close((JSON.parse(host.openYjs(configV2)) as { id: number }).id),
  );
  measure("  the state's base64", 7, () => decodeBase64(state));
  const bytes = decodeBase64(state);
  measure("  the state into a Y.Doc", 7, () => Y.applyUpdate(new Y.Doc(), bytes));
  measure("  checkYjs", 7, () => host.checkYjs(config));

  type Answer = { id: number; rev: number; blocks: { key: string }[] };
  const type = (name: string, call: (intent: string) => string, opened: Answer) => {
    const block = opened.blocks[2500]!.key;
    const at = { block, offset: 10 };
    let rev = (JSON.parse(call(JSON.stringify({ type: "select", anchor: at, head: at }))) as Answer)
      .rev;
    measure(name, 300, (index) => {
      const point = { block, offset: 10 + index };
      const text = index % 6 === 5 ? " " : "a";
      const intent = { type: "edit", from: point, to: point, text, applied: true, rev };
      ({ rev } = JSON.parse(call(JSON.stringify(intent))) as Answer);
    });
  };
  const local = JSON.parse(plain.open(json)) as Answer;
  type("a keystroke, plain host", (intent) => plain.dispatch(local.id, intent), local);
  const quiet = JSON.parse(host.openYjs(config)) as Answer;
  type("a keystroke, collab host, no presence", (intent) => host.dispatch(quiet.id, intent), quiet);
  const user = { name: "Lars", color: "#336699" };
  const live = JSON.parse(
    host.openYjs(JSON.stringify({ state, mac: true, user, focused: true })),
  ) as Answer;
  type("a keystroke, collab host, with presence", (intent) => host.dispatch(live.id, intent), live);

  const updates: string[] = [];
  app.on("update", (update: Uint8Array) => updates.push(encodeBase64(update)));
  const text = (app.getXmlFragment("default").get(1200) as Y.XmlElement).get(0) as Y.XmlText;
  for (let index = 0; index < 300; index++) text.insert(5 + index, "b");
  measure("another person's keystroke (applyUpdate)", 300, (index) =>
    host.applyUpdate(live.id, updates[index]!),
  );
}

const [mode] = root.arguments;
if (mode === "exchange") exchange();
else if (mode === "no-random") noRandom();
else if (mode === "bench") bench();
else throw new Error(`no mode "${mode}"`);
print("done");
