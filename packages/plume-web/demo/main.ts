import { parse, schema } from "@lydie/markdown";
import { lydiePreset } from "@lydie/plume";
import type { FormatState } from "@lydie/plume";
import { Plugin } from "prosemirror-state";

import { createEditor, formatState } from "../src/index";

const SAMPLE = `# Plume

Type here. This is prosemirror-view, but every key, command and Markdown shortcut comes from the same preset the native editors run.

Try \`- \`, \`1. \`, \`[] \`, \`> \` or \`# \` at the start of a line, and \`**bold**\`, \`*italic*\` or \`==highlight==\` anywhere. Backspace right after a shortcut takes it back.

- A list item
- Another, with a [[Wiki link]] in it
  - Nested, press Tab and Shift-Tab

1. Numbered
2. Press Return at the end of the line above

- [ ] A task, click its box
- [x] A finished one

> A quote
>
> > [!tip] A callout inside it
> > Containers are nodes here, as in any ProseMirror editor.

\`\`\`ts
const editor = createEditor(element, { schema, doc, preset });
editor.command("bold");
\`\`\`

---

The last paragraph.
`;

const BUTTONS: {
  label: string;
  name: string;
  args?: unknown;
  mark?: string;
  block?: string;
  level?: number;
}[] = [
  { label: "B", name: "bold", mark: "bold" },
  { label: "I", name: "italic", mark: "italic" },
  { label: "S", name: "strike", mark: "strike" },
  { label: "Code", name: "code", mark: "code" },
  { label: "Mark", name: "highlight", mark: "highlight" },
  { label: "H1", name: "heading", args: { level: 1 }, block: "heading", level: 1 },
  { label: "H2", name: "heading", args: { level: 2 }, block: "heading", level: 2 },
  { label: "Bullets", name: "bulletList" },
  { label: "Numbers", name: "orderedList" },
  { label: "Tasks", name: "taskList" },
  { label: "Quote", name: "blockquote" },
  { label: "Code block", name: "codeBlock", block: "codeBlock" },
  { label: "Indent", name: "indent" },
  { label: "Outdent", name: "outdent" },
  { label: "Undo", name: "undo" },
  { label: "Redo", name: "redo" },
];

const preset = lydiePreset(schema);
const toolbar = document.querySelector<HTMLElement>("#toolbar")!;
const panel = document.querySelector<HTMLElement>("#format")!;

function showFormat(format: FormatState) {
  const containers = new Set(format.containers);
  for (const button of buttons) {
    const active =
      (button.mark !== undefined && format.marks.includes(button.mark)) ||
      (button.block !== undefined &&
        format.block?.type === button.block &&
        (button.level === undefined || format.block.attrs.level === button.level)) ||
      containers.has(button.name);
    button.element.classList.toggle("active", active);
    const can =
      button.name === "undo"
        ? format.canUndo
        : button.name === "redo"
          ? format.canRedo
          : format.can[button.name];
    button.element.disabled = can === false;
  }
  panel.textContent = JSON.stringify(format, null, 2);
}

const toolbarPlugin = new Plugin({
  view: (view) => {
    showFormat(formatState(view.state, preset));
    return { update: (view) => showFormat(formatState(view.state, preset)) };
  },
});

const buttons = BUTTONS.map((button) => {
  const element = document.createElement("button");
  element.textContent = button.label;
  element.addEventListener("mousedown", (event) => event.preventDefault());
  element.addEventListener("click", () => {
    editor.command(button.name, button.args);
    editor.view.focus();
  });
  toolbar.append(element);
  return { ...button, element };
});

const editor = createEditor(document.querySelector<HTMLElement>("#editor")!, {
  schema,
  doc: parse(SAMPLE).doc,
  preset,
  plugins: [toolbarPlugin],
});

Object.assign(window, { plume: editor });
