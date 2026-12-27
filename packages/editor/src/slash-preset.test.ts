import { afterEach, expect, test } from "bun:test";

import { importDoc, schema } from "@lydie/markdown";
import { Session } from "@lydie/plume";
import { lydiePreset } from "@lydie/plume-lydie";
import { Editor } from "@tiptap/core";
import type { JSONContent } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";

import { createLydieExtensions } from "./extensions/index";
import { defaultSlashItems } from "./slash-items";

// The preset command a host without TipTap (the phone) runs for each entry of the web's `/` menu.
const PRESET_COMMANDS: Record<string, [name: string, args?: unknown]> = {
  paragraph: ["setParagraph"],
  heading1: ["setHeading", { level: 1 }],
  heading2: ["setHeading", { level: 2 }],
  heading3: ["setHeading", { level: 3 }],
  bulletList: ["bulletList"],
  orderedList: ["orderedList"],
  taskList: ["taskList"],
  toggle: ["turnInto", { type: "toggle" }],
  toggleHeading1: ["turnInto", { type: "toggleHeading1" }],
  toggleHeading2: ["turnInto", { type: "toggleHeading2" }],
  toggleHeading3: ["turnInto", { type: "toggleHeading3" }],
  blockquote: ["blockquote"],
  callout: ["setCallout", { kind: "note" }],
  codeBlock: ["setCodeBlock"],
  mathBlock: ["mathBlock"],
  table: ["insertTable", { rows: 3, columns: 3, header: true }],
  columns2: ["insertColumns", 2],
  columns3: ["insertColumns", 3],
  columns4: ["insertColumns", 4],
  horizontalRule: ["horizontalRule"],
};

const text = (value: string): JSONContent => ({ type: "text", text: value });
const p = (value?: string): JSONContent => ({
  type: "paragraph",
  ...(value ? { content: [text(value)] } : {}),
});

// Where the `/` menu is opened: the query is gone by the time an entry runs.
const PLACES: [name: string, content: JSONContent[], caret: number][] = [
  ["an empty line between two", [p("before"), p(), p("after")], 9],
  ["the end of a line", [p("Hello"), p("after")], 6],
  ["the middle of a line", [p("Hello"), p("after")], 4],
  ["a quote", [{ type: "blockquote", content: [p("quoted")] }, p("after")], 8],
  [
    "a list item",
    [{ type: "bulletList", content: [{ type: "listItem", content: [p("item")] }] }, p("after")],
    7,
  ],
  [
    "a heading",
    [{ type: "heading", attrs: { level: 1 }, content: [text("Title")] }, p("after")],
    6,
  ],
];

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
});

test("every entry of the web's / menu has a preset command with the same result", () => {
  expect(defaultSlashItems.map((item) => item.id).sort()).toEqual(
    Object.keys(PRESET_COMMANDS).sort(),
  );
  const differ: string[] = [];
  for (const item of defaultSlashItems) {
    for (const [place, content, caret] of PLACES) {
      editor?.destroy();
      editor = new Editor({
        extensions: createLydieExtensions(),
        content: { type: "doc", content },
      });
      const web = editor;
      web.view.dispatch(web.state.tr.setSelection(TextSelection.create(web.state.doc, caret)));
      item.run(web);

      const session = new Session({
        ...lydiePreset(schema, { mac: true }),
        schema,
        doc: importDoc({ type: "doc", content }),
        mac: true,
      });
      session.transact(
        session.state.tr.setSelection(TextSelection.create(session.state.doc, caret)),
      );
      const [name, args] = PRESET_COMMANDS[item.id]!;
      session.dispatch({ type: "command", name, args, rev: session.rev });

      const ours = {
        doc: importDoc(session.state.doc).toJSON(),
        selection: [session.state.selection.anchor, session.state.selection.head],
      };
      const theirs = {
        doc: importDoc(web.state.doc).toJSON(),
        selection: [web.state.selection.anchor, web.state.selection.head],
      };
      if (JSON.stringify(ours) !== JSON.stringify(theirs)) {
        differ.push(`${item.id} in ${place}`);
      }
    }
  }
  expect(differ).toEqual([]);
});
