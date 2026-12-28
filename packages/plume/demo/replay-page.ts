// The conformance recordings (conformance/*.json) replayed through this demo's adapter, for
// `demo/replay.ts` to drive in a browser. Typing and composing come from the browser itself
// (the script presses keys); everything else is sent as the adapter sends it.
import { Step } from "prosemirror-transform";

import type { Block, Request, Update } from "../src/index";
import { Ordinals, sessionFor } from "../test/conformance";
import type { ConformanceScript, Expected, Suite } from "../test/conformance";
import { DomView, readText } from "./view";

type Recorded = ConformanceScript;

type Place = { node: Node; offset: number };

// The browser's own replacement: the text goes in with the first letter it replaces, whatever
// elements the rest is in.
function replaceText(start: Place, end: Place, text: string) {
  if (start.node === end.node && start.offset === end.offset) {
    if (start.node instanceof Text) start.node.insertData(start.offset, text);
    else start.node.insertBefore(new Text(text), start.node.childNodes[start.offset] ?? null);
    return;
  }
  const range = new Range();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const texts = document.createTreeWalker(editorOf(start.node), NodeFilter.SHOW_TEXT);
  let first = true;
  const edits: (() => void)[] = [];
  for (let node = texts.nextNode() as Text | null; node; node = texts.nextNode() as Text | null) {
    const from = node === start.node ? start.offset : 0;
    const to = node === end.node ? end.offset : node.data.length;
    if (!range.intersectsNode(node) || from >= to) continue;
    const held = node;
    const inserted = first ? text : "";
    first = false;
    edits.push(() => held.replaceData(from, to - from, inserted));
  }
  for (const edit of edits) edit();
}
const editorOf = (node: Node) => node.parentElement!.closest("#editor")!;

export function installReplay(suite: Suite) {
  const editor = document.querySelector<HTMLElement>("#editor")!;
  let view: DomView | null = null;
  let session: ReturnType<typeof sessionFor> | null = null;
  let ids = new Ordinals();
  let held = new Map<string, Block>();
  let last: Update | null = null;
  let requests: Request[] = [];

  const toKeys = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(toKeys);
    if (!value || typeof value !== "object") return value;
    const out: Record<string, unknown> = {};
    for (const [name, item] of Object.entries(value)) {
      out[name] =
        (name === "block" || name === "key") && typeof item === "string" && /^k\d+$/.test(item)
          ? ids.key(item)
          : toKeys(item);
    }
    return out;
  };

  // What the adapter holds and shows against what the recording expects; the differences.
  const check = (
    expected: Omit<Expected, "handled" | "requests" | "ruled"> & Partial<Expected>,
  ) => {
    const differences: string[] = [];
    ids.learn(view!.blocks);
    const wanted = expected.blocks.map((block) =>
      typeof block === "string" ? held.get(block)! : block,
    );
    held = new Map(wanted.map((block) => [block.key, block]));
    const got = ids.blocks(view!.blocks);
    if (got.length !== wanted.length)
      differences.push(`${got.length} blocks, expected ${wanted.length}`);
    for (const [index, block] of wanted.entries()) {
      const mine = got[index];
      if (JSON.stringify(mine) !== JSON.stringify(block)) {
        differences.push(
          `block ${index}: ${JSON.stringify(mine)} expected ${JSON.stringify(block)}`,
        );
      }
    }
    const shown = view!.mismatch();
    if (shown) differences.push(`screen: ${shown}`);
    const selection = ids.selection(view!.selection);
    if (JSON.stringify(selection) !== JSON.stringify(expected.selection)) {
      differences.push(
        `selection ${JSON.stringify(selection)} expected ${JSON.stringify(expected.selection)}`,
      );
    }
    if (last && expected.format) {
      const format = { marks: last.format.marks, block: last.format.block };
      if (JSON.stringify(format) !== JSON.stringify(expected.format))
        differences.push(
          `format ${JSON.stringify(format)} expected ${JSON.stringify(expected.format)}`,
        );
    }
    if (last && expected.ruled !== undefined && last.ruled !== expected.ruled)
      differences.push(`ruled ${last.ruled} expected ${expected.ruled}`);
    if (last && expected.handled !== undefined && last.handled !== expected.handled)
      differences.push(`handled ${last.handled} expected ${expected.handled}`);
    if (last && expected.handled !== undefined) {
      const find = JSON.stringify(ids.find(last.find));
      if (find !== JSON.stringify(expected.find))
        differences.push(`find ${find} expected ${JSON.stringify(expected.find)}`);
    }
    if (expected.requests && JSON.stringify(requests) !== JSON.stringify(expected.requests))
      differences.push(
        `requests ${JSON.stringify(requests)} expected ${JSON.stringify(expected.requests)}`,
      );
    return differences;
  };

  const replay = {
    open(script: Recorded): string[] {
      view?.destroy();
      ids = new Ordinals();
      held = new Map();
      last = null;
      session = sessionFor(suite, script, script.doc);
      view = new DomView(editor, session, ({ update }) => {
        last = update;
        requests.push(...update.requests);
      });
      editor.focus();
      view.reveal();
      ids.learn(view.blocks);
      return check(script.start);
    },
    // Before a step the browser drives: no updates yet, no requests.
    begin() {
      requests = [];
    },
    step(step: Recorded["steps"][number]) {
      requests = [];
      if (step.do === "intent") {
        for (let time = 0; time < (step.times ?? 1); time++)
          view!.send(toKeys(step.intent) as Parameters<DomView["send"]>[0]);
        view!.reveal();
      } else if (step.do === "replace") {
        const { from, to, text, selection } = toKeys(step) as typeof step;
        const [start, end] = [view!.domAt(from)!, view!.domAt(to)!];
        const word = new StaticRange({
          startContainer: start.node,
          startOffset: start.offset,
          endContainer: end.node,
          endOffset: end.offset,
        });
        const about = { inputType: "insertReplacementText", data: text, bubbles: true };
        editor.dispatchEvent(new InputEvent("beforeinput", { ...about, targetRanges: [word] }));
        replaceText(start, end, text);
        const caret = view!.domAt(selection.head)!;
        document.getSelection()!.collapse(caret.node, caret.offset);
        editor.dispatchEvent(new InputEvent("input", about));
        const now = document.getSelection()!;
        const left = view!.pointAt(now.focusNode, now.focusOffset);
        if (left?.offset !== view!.selection?.head.offset) throw new Error("the caret moved");
      } else if (step.do === "remote") {
        const tr = session!.state.tr;
        for (const json of step.steps) tr.step(Step.fromJSON(session!.state.schema, json));
        session!.transact(step.undoable === false ? tr.setMeta("addToHistory", false) : tr);
      } else if (step.do === "decorate") {
        if ("find" in step) session!.find(step.find);
        else view!.decorate(step.group, toKeys(step.decorations) as typeof step.decorations);
      }
    },
    check,
    text: () => readText(editor),
  };
  Object.assign(window, { replay });
}
