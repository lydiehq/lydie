// Runs in Bun and in a bare JavaScript engine (JavaScriptCore's `jsc`), so no imports from
// outside the engine and no globals beyond the language.
import { createHost, Session, standardPreset, standardSchema, TextModel } from "../src/index";
import type { Intent } from "../src/index";

declare const preciseTime: (() => number) | undefined;
declare const print: ((line: string) => void) | undefined;

const now =
  typeof preciseTime === "function" ? () => preciseTime() * 1000 : () => performance.now();
const say = typeof print === "function" ? print : (line: string) => console.log(line);

// The schema a host gets when it sends none, so the host is measured on the same document.
const schema = standardSchema;

// Top-level nodes; with the lists' items that is 6,358 blocks.
const BLOCKS = 5000;
const SENTENCE = "The quick brown fox jumps over the lazy dog and keeps on running. ";

function document() {
  const n = schema.nodes;
  const content = [];
  for (let index = 0; content.length < BLOCKS; index++) {
    if (index % 20 === 0) {
      content.push(n.heading!.create({ level: 2 }, schema.text(`Section ${index / 20}`)));
    } else if (index % 7 === 0) {
      const items = [0, 1, 2].map((item) =>
        n.listItem!.create(null, n.paragraph!.create(null, schema.text(`Item ${item}`))),
      );
      content.push(n.bulletList!.create(null, items));
    } else {
      content.push(
        n.paragraph!.create(null, [
          schema.text(SENTENCE.repeat(2)),
          schema.text("Bold words.", [schema.marks.bold!.create()]),
          schema.text(SENTENCE),
        ]),
      );
    }
  }
  return n.doc!.create(null, content);
}

function measure(name: string, budget: number, times: number, run: (index: number) => void) {
  const samples: number[] = [];
  for (let index = 0; index < times; index++) {
    const start = now();
    run(index);
    samples.push(now() - start);
  }
  samples.sort((a, b) => a - b);
  const at = (share: number) =>
    samples[Math.min(samples.length - 1, Math.floor(samples.length * share))]!;
  const p95 = at(0.95);
  say(
    `${name.padEnd(34)} median ${at(0.5).toFixed(3)} ms  p95 ${p95.toFixed(3)} ms  budget ${budget} ms  ${p95 <= budget ? "ok" : "OVER"}`,
  );
}

export function run() {
  const doc = document();
  const preset = standardPreset(schema);
  let session!: Session;
  measure("open 5,000 blocks", 100, 5, () => {
    session = new Session({ ...preset, schema, doc, mac: true });
    session.snapshot();
  });
  // What a native app pays to open, in parts: JSON in, the ProseMirror document, the text
  // model, the snapshot as JSON out. The budget is for the whole.
  const config = JSON.stringify({ doc: doc.toJSON(), mac: true });
  const host = createHost();
  measure("  host: open, in all", 100, 5, () => {
    host.close(JSON.parse(host.open(config)).id);
  });
  let parsed!: { doc: unknown };
  measure("  JSON.parse", 100, 5, () => {
    parsed = JSON.parse(config);
  });
  measure("  document from JSON", 100, 5, () => {
    schema.nodeFromJSON(parsed.doc);
  });
  measure("  text model", 100, 5, () => {
    new TextModel(doc, preset.definitions);
  });
  let snapshot!: ReturnType<Session["snapshot"]>;
  measure("  session and snapshot", 100, 5, () => {
    snapshot = new Session({ ...preset, schema, doc, mac: true }).snapshot();
  });
  measure("  JSON.stringify", 100, 5, () => {
    JSON.stringify(snapshot);
  });
  const blocks = session.blocks;
  const key = blocks[Math.floor(blocks.length / 2)]!.key;
  let offset = 10;
  const edit = (text: string): Intent => {
    const point = { block: key, offset };
    offset += text.length;
    return { type: "edit", from: point, to: point, text, applied: true };
  };
  session.dispatch({
    type: "select",
    anchor: { block: key, offset },
    head: { block: key, offset },
  });
  measure("typing a character", 4, 500, (index) => {
    session.dispatch(edit(index % 6 === 5 ? " " : "a"));
  });
  // Not typing: one frame is the budget. Most of it is ProseMirror rebuilding the top level of
  // the document, which is linear in the number of top-level blocks.
  measure("Return, then Backspace", 16, 200, (index) => {
    session.dispatch(
      index % 2 ? { type: "delete", direction: "backward", unit: "character" } : { type: "split" },
    );
  });
  measure("moving the caret", 4, 500, (index) => {
    const point = { block: key, offset: index % 40 };
    session.dispatch({ type: "select", anchor: point, head: point });
  });
  // Every heading marked, as a find for "Section" would: each keystroke maps them all.
  const found: { id: string; type: string; from: number; to: number }[] = [];
  session.state.doc.forEach((node, pos) => {
    if (node.type.name === "heading") {
      found.push({ id: String(pos), type: "match", from: pos + 1, to: pos + 8 });
    }
  });
  session.setDecorations("find", found);
  measure(`typing, ${found.length} decorations`, 4, 500, (index) => {
    session.dispatch(edit(index % 6 === 5 ? " " : "a"));
  });
}
