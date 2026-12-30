import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";

import { loadDefinition, standardBehaviour, standardPreset } from "@lydie/plume";
import { STANDARD } from "@lydie/plume/testing/conformance";
import { parse } from "@lydie/plume/testing/markdown";
import { testSchema as schema } from "@lydie/plume/testing/schema";
import { EditorState, Plugin, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";

import { runIn } from "../test/recordings";
import { replaySuite } from "../test/replay-suite";
import { macKeyEvent } from "../test/web";
import { createEditor } from "./editor";
import { plumePlugins } from "./plugins";
import { plainViews } from "./views";

replaySuite(join(import.meta.dir, "../../plume/conformance"), runIn(STANDARD), [
  "Japanese: Return splits while the kana are still marked",
  "Korean without marked text: a letter that leaves its syllable for the next",
  "Shift-Tab on blocks of two depths leaves whole blocks selected",
  "a composition ended by a tap in another block, in a link, and by selecting text",
  "a composition ends where it is when blocks are selected or the caret goes elsewhere",
  "a composition that makes a list, a heading and a quote waits for its end",
  "a correction across the edge of bold, of code and of a link",
  "a correction taken back: Backspace over the space, then the word as it was typed",
  "a correction to a word that ends a block, before Return, and in the item after",
  "a slow composition is one step to undo",
  "a text replacement expands: to words, to an address and to what Markdown reads",
  "a word corrected after the caret leaves the caret before it",
  "a word corrected after the caret, in an item, with the caret staying in its word",
  "a word corrected as the space comes, after the space, and when the caret is a word on",
  "an autocorrection in the middle of a word leaves the caret where the view put it",
  "an input method over selected blocks",
  "autocorrections keep the marks of the word they replace",
  "autocorrections: a word before the caret, in an item, a heading and a quote",
  "blocks selected in a list stay selected when it is made another kind, and Enter leaves them",
  "changes from elsewhere during a composition: another block, before it, after it",
  "corrections in a code block, in inline code and in a link's text are taken as any other",
  "dictation: words that grow and are put right, a full stop, and undo",
  "emoji from the picker come whole and go whole: families, skin tones, flags, in bold and over text",
  "pasted attributes that say nothing have the schema's default",
  "pasted content cut open where it holds nothing is closed, and one lifted out is whole",
  "pasted content that the schema does not allow is put right",
  "punctuation a keyboard rewrites: an ellipsis, a full stop for two spaces, quotes",
  "someone else deletes some of what an input method shows, then all of it",
  "someone else deletes the block an input method composes in",
  "someone else makes the line an input method composes in a heading",
  "someone else splits the line an input method composes in, before and after its text",
  "someone else writes in the line between a word and its correction, and in the word",
  "someone else writes inside, right before and right after what an input method shows",
  "text beside a composition removed by someone else",
  "two spaces to a full stop, a capital after it, and a lone i",
  "undo after a correction: the letters typed around it go with it",
  "undo, bold and Tab while an input method composes",
]);

afterEach(() => document.body.replaceChildren());

const EDITING_LINKS = (() => {
  const standard = standardBehaviour();
  const editLink = { key: "Mod-k", do: [{ do: "editLink", mark: "link" }] };
  return { ...standard, keys: [...standard.keys, editLink] };
})();

test("what the preset's commands ask of the host reaches onRequest", () => {
  const element = document.createElement("div");
  document.body.append(element);
  const requests: unknown[] = [];
  const doc = parse("a [link](https://a.co)\n").doc;
  const editor = createEditor(element, {
    schema,
    doc,
    preset: loadDefinition(EDITING_LINKS, { schema, mac: true }).preset,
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
    const doc = parse("x\n").doc;
    const preset = standardPreset(schema, { mac: true });
    const state = EditorState.create({
      doc,
      plugins: [before, ...plumePlugins(preset, { mac: true, paste })],
    });
    const element = document.createElement("div");
    document.body.append(element);
    const view = new EditorView(element, {
      state,
      nodeViews: plainViews(schema, preset).nodeViews,
    });
    view.pasteText("one\n\ntwo");
    expect(seen).toEqual(["one|two"]);
    expect(view.state.doc.textBetween(0, view.state.doc.content.size, "|")).toBe("one|twox");
    view.destroy();
  }
});
