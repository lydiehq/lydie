import { parse, schema } from "@lydie/markdown";

import { Session } from "../src/index";
import type { FormatState, Patch } from "../src/index";
import { lydiePreset } from "../test/lydie";
import { DomView } from "./view";
import type { Exchange } from "./view";

const SAMPLE = `# Plume

Type here. Every keystroke is shown by the browser first, then reported to the engine, which answers with **patches**. Plain typing needs none: watch the log.

Try \`- \`, \`1. \`, \`[] \`, \`> \` or \`# \` at the start of a line, and \`**bold**\`, \`*italic*\` or \`==highlight==\` anywhere.

- A list item
- Another, with a [[Wiki link]] in it
  - Nested, press Tab and Shift-Tab

1. Numbered
2. Press Return at the end of the line above: this one renumbers without its text being sent

- [ ] A task, click its box
- [x] A finished one

> A quote
>
> > [!tip] A callout inside it
> > Containers are attributes of a block, not text.

\`\`\`ts
const session = new Session({ schema, doc });
session.dispatch({ type: "split" });
\`\`\`

---

| Surface | View |
| --- | --- |
| iOS | UITextView |
| Android | EditText |

The last paragraph. Start the collaborator and keep typing somewhere else.
`;

const preset = lydiePreset();
const editor = document.querySelector<HTMLElement>("#editor")!;
const toolbar = document.querySelector<HTMLElement>("#toolbar")!;
const log = document.querySelector<HTMLElement>("#log")!;
const stats = document.querySelector<HTMLElement>("#stats")!;

let session: Session;
let view: DomView | null = null;
let slowest = 0;
let quiet = 0;
let sent = 0;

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
  { label: "Undo", name: "undo" },
  { label: "Redo", name: "redo" },
];

const buttons = BUTTONS.map((button) => {
  const element = document.createElement("button");
  element.textContent = button.label;
  element.addEventListener("mousedown", (event) => event.preventDefault());
  element.addEventListener("click", () => view?.command(button.name, button.args));
  toolbar.append(element);
  return { ...button, element };
});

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
}

const clip = (text: string) => JSON.stringify(text.length > 24 ? `${text.slice(0, 24)}…` : text);

function describe(patch: Patch): string {
  if (patch.type === "splice") {
    const parts = [];
    if (patch.remove.length) parts.push(`remove ${patch.remove.length}`);
    if (patch.insert.length)
      parts.push(
        `insert ${patch.insert.map((block) => `${block.type} ${clip(block.text)}`).join(", ")}`,
      );
    return `splice: ${parts.join(", ")}`;
  }
  const what = patch.whole
    ? "whole block"
    : patch.text
      ? `text ${patch.text.from}–${patch.text.to} → ${clip(patch.text.insert)}`
      : "formatting only";
  return `update ${patch.block.type} ${clip(patch.block.text)}: ${what}`;
}

function onExchange({ intent, update, ms }: Exchange) {
  showFormat(update.format);
  sent++;
  slowest = Math.max(slowest, ms);
  if (!update.patches.length && !update.reset) quiet++;
  stats.innerHTML = "";
  for (const [name, value] of [
    ["Revision", String(update.rev)],
    ["Blocks", String(session.blocks.length)],
    ["Intents", String(sent)],
    ["Answered without a patch", String(quiet)],
    ["Slowest dispatch", `${slowest.toFixed(2)} ms`],
  ] as const) {
    const term = document.createElement("dt");
    term.textContent = name;
    const detail = document.createElement("dd");
    detail.textContent = value;
    stats.append(term, detail);
  }
  if (intent?.type === "select" && !update.patches.length) return;

  const item = document.createElement("li");
  const head = document.createElement("div");
  head.className = intent ? "intent" : "intent remote";
  if (!intent) head.textContent = "from elsewhere (transact)";
  else if (intent.type === "edit") {
    head.textContent = `edit ${intent.applied ? "(already shown)" : "(asked of the engine)"} ${clip(intent.text)}${intent.composing ? " composing" : ""}`;
  } else if (intent.type === "command") head.textContent = `command ${intent.name}`;
  else if (intent.type === "key")
    head.textContent = `key ${intent.key}${update.handled ? "" : " (not handled)"}`;
  else if (intent.type === "delete") head.textContent = `delete ${intent.direction} ${intent.unit}`;
  else if (intent.type === "event") head.textContent = `event ${intent.name}`;
  else head.textContent = intent.type;
  item.append(head);
  const lines = update.reset ? ["reset: the whole document"] : update.patches.map(describe);
  const body = document.createElement("div");
  body.className = lines.length ? "patches" : "patches none";
  body.textContent = lines.length
    ? lines.slice(0, 6).join("\n") + (lines.length > 6 ? `\n… ${lines.length - 6} more` : "")
    : "no patch";
  item.append(body);
  log.prepend(item);
  while (log.children.length > 60) log.lastElementChild!.remove();
}

function load(markdown: string) {
  view?.destroy();
  slowest = 0;
  quiet = 0;
  sent = 0;
  log.innerHTML = "";
  const doc = parse(markdown).doc;
  const start = performance.now();
  session = new Session({
    ...preset,
    schema,
    doc,
    mac: /Mac|iPhone|iPad/.test(navigator.platform),
  });
  view = new DomView(editor, session, onExchange);
  Object.assign(window, { plume: { session, view } });
  const item = document.createElement("li");
  item.textContent = `opened ${session.blocks.length} blocks in ${(performance.now() - start).toFixed(1)} ms (engine and drawing)`;
  log.prepend(item);
  showFormat(session.snapshot().format);
}

function long() {
  const parts = [];
  for (let index = 0; parts.length < 5000; index++) {
    if (index % 20 === 0) parts.push(`## Section ${index / 20 + 1}`);
    else if (index % 7 === 0) parts.push("- One\n- Two\n- Three");
    else
      parts.push(
        `Paragraph ${index}. The quick brown fox jumps over the lazy dog, **boldly**, and keeps on running.`,
      );
  }
  return parts.join("\n\n");
}

// Someone else typing at the end of the document, the way a Yjs binding would deliver it.
const WORDS = " Meanwhile someone else keeps writing at the end of this page.".split("");
let typing: ReturnType<typeof setInterval> | null = null;
let letter = 0;
const collaborator = document.querySelector<HTMLButtonElement>("#collaborator")!;
collaborator.addEventListener("click", () => {
  if (typing) {
    clearInterval(typing);
    typing = null;
    collaborator.textContent = "Start a collaborator";
    return;
  }
  collaborator.textContent = "Stop the collaborator";
  typing = setInterval(() => {
    const { doc } = session.state;
    const last = doc.lastChild;
    if (!last?.isTextblock) return;
    session.transact(
      session.state.tr.insertText(WORDS[letter++ % WORDS.length]!, doc.content.size - 1),
    );
  }, 180);
});
document.querySelector("#long")!.addEventListener("click", () => load(long()));
document.querySelector("#sample")!.addEventListener("click", () => load(SAMPLE));

load(SAMPLE);
