import { afterEach, expect, setSystemTime, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parse, schema as lydieSchema } from "@lydie/markdown";
import { lydiePreset } from "@lydie/plume";
import { EditorState, Plugin, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";

import { sessionDriver } from "../test/drive";
import { schemasOf, stepsOf } from "../test/recordings";
import type { Recorded } from "../test/recordings";
import { macKeyEvent, webDriver } from "../test/web";
import type { Outcome } from "../test/web";
import { createEditor } from "./editor";
import { plumePlugins } from "./plugins";
import { plainViews } from "./views";

// The scripts are @lydie/plume's conformance recordings (packages/plume/conformance), the ones
// every adapter replays. Each runs through a Plume Session and through prosemirror-view with the
// same preset; after every step both hold the same document, selection and toolbar state. A
// script with a step prosemirror-view has no part in (the phone's cell sheet, blocks picked by
// their handles, an autocorrection, HTML, which the browser parses here) is left to the adapters. `differs` says
// why the two may not agree yet; such a script must still differ.
const DIR = join(import.meta.dir, "../../plume/conformance");
const RECORDED = readdirSync(DIR)
  .filter((file) => file.endsWith(".json"))
  .sort()
  .map((file) => JSON.parse(readFileSync(join(DIR, file), "utf8")) as Recorded);

afterEach(() => {
  setSystemTime();
  document.body.replaceChildren();
});

const LEFT_TO_ADAPTERS: string[] = [];

for (const script of RECORDED) {
  const steps = stepsOf(script);
  if (!steps) {
    LEFT_TO_ADAPTERS.push(script.name);
    continue;
  }
  for (const { name: schemaName, schema, preset } of schemasOf(script)) {
    const run = script.differs ? test.failing : test;
    run(`${schemaName}${script.preset.tables ? ", grid" : ""}: ${script.name}`, async () => {
      const doc = schema.nodeFromJSON(script.doc);
      const session = sessionDriver(schema, doc, preset);
      const web = webDriver(schema, doc, preset);
      const start = Date.UTC(2026, 0, 1);
      for (const [index, step] of steps.entries()) {
        // A second apart, so each step is its own undo step on both sides.
        setSystemTime(start + index * 1000);
        await session.run(step);
        await web.run(step);
        const expected: Outcome = session.outcome();
        expect({ step: index, ...web.outcome() }).toEqual({ step: index, ...expected });
      }
      web.destroy();
      session.destroy();
    });
  }
}

// Which recordings only adapters replay, so a change in that list is seen.
test("the recordings left to the adapters: a cell sheet, handles, HTML, the platform's own edits", () => {
  expect([...new Set(LEFT_TO_ADAPTERS)].sort()).toEqual([
    "HTML pasted: a Google Docs line into a paragraph, a list after it",
    "HTML pasted: an image inside a paragraph splits it",
    "a table as one object, a cell edited through editCell",
    "a table as one object: a cell of two paragraphs edited, one with an image refused",
    "a word corrected after the caret leaves the caret before it",
    "an autocorrection in the middle of a word leaves the caret where the view put it",
    "blocks selected by their handles, and typing over them",
  ]);
});

test("what the preset's commands ask of the host reaches onRequest", () => {
  const element = document.createElement("div");
  document.body.append(element);
  const requests: unknown[] = [];
  const doc = lydieSchema.nodeFromJSON(parse("a [link](https://a.co)\n").doc.toJSON());
  const editor = createEditor(element, {
    schema: lydieSchema,
    doc,
    preset: lydiePreset(lydieSchema, { mac: true }),
    mac: true,
    onRequest: (request) => requests.push(request),
  });
  editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(doc, 4)));
  editor.view.dom.dispatchEvent(
    new KeyboardEvent("keydown", { ...macKeyEvent("Mod-k"), bubbles: true, cancelable: true }),
  );
  expect(requests).toEqual([{ type: "host", name: "editLink", payload: { href: "https://a.co" } }]);
  editor.destroy();
});

test("a plugin asked before the preset sees plain text pasted as a real slice; `paste: false` leaves it", () => {
  for (const paste of [true, false]) {
    const seen: string[] = [];
    const before = new Plugin({
      props: {
        handlePaste: (_view, _event, slice) => {
          seen.push(slice.content.textBetween(0, slice.content.size, "|"));
          return false;
        },
      },
    });
    const doc = lydieSchema.nodeFromJSON(parse("x\n").doc.toJSON());
    const preset = lydiePreset(lydieSchema, { mac: true });
    const state = EditorState.create({
      doc,
      plugins: [before, ...plumePlugins(preset, { mac: true, paste })],
    });
    const element = document.createElement("div");
    document.body.append(element);
    const view = new EditorView(element, {
      state,
      nodeViews: plainViews(lydieSchema, preset).nodeViews,
    });
    view.pasteText("one\n\ntwo");
    expect(seen).toEqual(["one|two"]);
    expect(view.state.doc.textBetween(0, view.state.doc.content.size, "|")).toBe("one|twox");
    view.destroy();
  }
});
