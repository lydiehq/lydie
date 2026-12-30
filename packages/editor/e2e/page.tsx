// Lydie's web editor on a page, as the app's document view mounts it (plugins/editor-view/src/DocView.tsx),
// for the recordings to be replayed in.
import { lydiePreset } from "@lydie/plume-lydie";
import { runCommand } from "@lydie/plume-web";
import { installReplay } from "@lydie/plume-web/testing/e2e/replay-page";
import type { Mounted } from "@lydie/plume-web/testing/web";
import type { Editor } from "@tiptap/core";
import { CellSelection } from "@tiptap/pm/tables";
import { createRoot } from "react-dom/client";

import { defaultSlashItems, editorFormat, LydieEditor } from "../src/index";
import { runsOf } from "./runs";

const noDocuments = () => Promise.resolve([]);
// The host's answer is a step of its own in a recording (`respond`).
const noAnswer = () => new Promise<null>(() => {});

function cellAt(doc: Editor["state"]["doc"], pos: number) {
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth--) {
    const role = $pos.node(depth).type.spec.tableRole as string | undefined;
    if (role === "cell" || role === "header_cell")
      return { pos: $pos.before(depth), table: $pos.before(depth - 2) };
  }
  return null;
}

async function mount(doc: Editor["state"]["doc"]): Promise<Mounted> {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const editor = await new Promise<Editor>((created) => {
    root.render(
      <LydieEditor
        aria-label="Document content"
        content={doc.toJSON()}
        onCreate={created}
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
  });
  return {
    view: editor.view,
    // The editor's own has its tables as objects: prosemirror-tables runs them.
    preset: lydiePreset(editor.schema, { fold: "editor", mac: true, tables: "grid" }),
    format: () => editorFormat(editor)!,
    command: (name, args) => runCommand(editor.view, name, args),
    destroy() {
      root.unmount();
      element.remove();
    },
    button: (dom) =>
      dom.tagName === "LI"
        ? dom.querySelector("input[type=checkbox]")
        : (dom.closest("[data-type=callout]") ?? dom).querySelector(
            ":scope > button[data-toggle-button], :scope > [data-callout-title] > button",
          ),
    cellsBetween(page, a, b) {
      const [anchor, head] = [cellAt(page, a), cellAt(page, b)];
      return anchor && head && anchor.pos !== head.pos && anchor.table === head.table
        ? CellSelection.create(page, anchor.pos, head.pos)
        : null;
    },
  };
}

installReplay(runsOf, mount);
