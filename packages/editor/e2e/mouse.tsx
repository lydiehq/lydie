// Lydie's web editor with one page of text, a table and a list, for mouse.e2e.ts.
import type { Editor, JSONContent } from "@tiptap/core";
import { CellSelection } from "@tiptap/pm/tables";
import { createRoot } from "react-dom/client";

import { defaultSlashItems, LydieEditor } from "../src/index";

const line = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  content,
});
const text = (words: string): JSONContent => ({ type: "text", text: words });
const link: JSONContent = { type: "wikiLink", attrs: { target: "Page" } };
const doc: JSONContent = {
  type: "doc",
  content: [
    line(text("First line of words to select")),
    line(text("Second line here "), link),
    {
      type: "table",
      content: ["A", "B", "C"].map((row) => ({
        type: "tableRow",
        content: ["1", "2", "3"].map((column) => ({
          type: row === "A" ? "tableHeader" : "tableCell",
          content: [line(text(`cell ${row}${column}`))],
        })),
      })),
    },
    {
      type: "bulletList",
      content: ["item one", "item two"].map((words) => ({
        type: "listItem",
        content: [line(text(words))],
      })),
    },
    line(text("Last line of the page")),
    {
      type: "callout",
      attrs: { kind: "note", title: "Folds", fold: "open" },
      content: [line(text("Inside"))],
    },
  ],
};

const opened: string[] = [];
const noDocuments = () => Promise.resolve([]);
const noAnswer = () => new Promise<null>(() => {});
const root = createRoot(document.body.appendChild(document.createElement("div")));

function show(editable: boolean, created?: (editor: Editor) => void) {
  root.render(
    <LydieEditor
      aria-label="Document content"
      content={doc}
      editable={editable}
      onCreate={created}
      onOpenWikiLink={({ target }) => opened.push(target)}
      placeholder="Write something, or press / for commands"
      slashItems={defaultSlashItems}
      searchDocuments={noDocuments}
      createSubPage={noAnswer}
      dragHandle="⠿"
      addBlockButton="+"
      bubbleMenu={() => "B"}
      renderEmbed={({ target }) => <span>{target}</span>}
    />,
  );
}

const editor = await new Promise<Editor>((created) => {
  show(true, created);
});

function selected() {
  const { doc: page, selection } = editor.state;
  const words = (from: number, to: number) => page.textBetween(from, to, "|", "[link]");
  if (!(selection instanceof CellSelection)) return words(selection.from, selection.to);
  const cells: string[] = [];
  selection.forEachCell((cell) => cells.push(cell.textContent));
  return cells.join(" ");
}

const mouse = {
  selected,
  caret: () => (editor.state.selection.empty ? editor.state.selection.$from.parentOffset : null),
  blocks: () => editor.getJSON().content.map((block) => words(block)),
  opened: () => opened.splice(0),
  fold: () =>
    editor.getJSON().content.find(({ type }) => type === "callout")?.attrs?.fold as string,
  editable(on: boolean) {
    show(on);
    editor.setEditable(on, false);
  },
  // As someone else's change arrives: it is not the person's and not theirs to undo.
  elsewhere: (typed: string) =>
    editor.view.dispatch(editor.state.tr.insertText(typed, 1).setMeta("addToHistory", false)),
};
const words = (block: JSONContent): string =>
  block.type === "columnList"
    ? `(${(block.content ?? []).map((column) => (column.content ?? []).map(words).join(",")).join(" + ")})`
    : (block.text ?? (block.content ?? []).map(words).join(block.type === "paragraph" ? "" : " "));

export type Mouse = typeof mouse;
Object.assign(window, { mouse });
