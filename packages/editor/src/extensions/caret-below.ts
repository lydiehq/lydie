// A click inside a container below its last block, where that block (a table, code, an embed, a
// folded callout) ends in no line to type in: the caret stops in a new line there. Which blocks
// and what becomes of an unused line are the preset's, as for ArrowDown out of them.
import { closedEnds } from "@lydie/plume-lydie";
import { onTextClick, runCommand } from "@lydie/plume-web";
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

function clickBelow(view: EditorView, pos: number, event: MouseEvent): boolean {
  if (!view.editable || event.button !== 0) return false;
  if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
  const { doc } = view.state;
  for (const end of closedEnds(doc, pos)) {
    const $end = doc.resolve(end);
    const last = view.nodeDOM(end - $end.nodeBefore!.nodeSize);
    const container = view.nodeDOM($end.before());
    if (!(last instanceof HTMLElement) || !(container instanceof HTMLElement)) continue;
    const box = container.getBoundingClientRect();
    const inside =
      event.clientX >= box.left && event.clientX <= box.right && event.clientY <= box.bottom;
    if (!inside || event.clientY <= last.getBoundingClientRect().bottom) continue;
    return runCommand(view, "lineAt", { pos: end });
  }
  return false;
}

export const CaretBelow = Extension.create({
  name: "caretBelow",
  priority: 115,

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("caretBelow"),
        props: { handleClick: onTextClick(clickBelow) },
      }),
    ];
  },
});
