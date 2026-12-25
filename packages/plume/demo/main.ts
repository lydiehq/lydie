import { parse, schema } from "@lydie/markdown";

import { htmlClipboard } from "../src/html/index";
import { lydiePreset, Session } from "../src/index";
import type { DecorationSpec, FormatState, Patch, Request } from "../src/index";
import { installReplay } from "./replay-page";
import { SAMPLE } from "./sample";
import { DomView } from "./view";
import type { Exchange } from "./view";

const mac = /Mac|iPhone|iPad/.test(navigator.platform);
const preset = { ...lydiePreset(schema, { mac, tables: "grid" }), ...htmlClipboard(schema) };
const editor = document.querySelector<HTMLElement>("#editor")!;
const toolbar = document.querySelector<HTMLElement>("#toolbar")!;
const log = document.querySelector<HTMLElement>("#log")!;
const stats = document.querySelector<HTMLElement>("#stats")!;
const saving = document.querySelector<HTMLElement>("#save")!;
const findBox = document.querySelector<HTMLInputElement>("#find")!;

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
  { label: "H1", name: "setHeading", args: { level: 1 }, block: "heading", level: 1 },
  { label: "H2", name: "setHeading", args: { level: 2 }, block: "heading", level: 2 },
  { label: "Bullets", name: "bulletList" },
  { label: "Numbers", name: "orderedList" },
  { label: "Tasks", name: "taskList" },
  { label: "Quote", name: "blockquote" },
  { label: "Callout", name: "setCallout", args: { kind: "note" } },
  { label: "Code block", name: "setCodeBlock", block: "codeBlock" },
  { label: "Table", name: "insertTable", args: { rows: 2, columns: 2, header: true } },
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
      : "formatting or decorations only";
  return `update ${patch.block.type} ${clip(patch.block.text)}: ${what}`;
}

// What this page does as the host: a sub-page is "made" after a moment and answered with a
// link; the other requests are only logged.
function host(request: Request) {
  if (request.type === "host" && request.name === "createSubPage" && request.id) {
    const title = (request.payload as { title?: string } | undefined)?.title || "Untitled";
    const id = request.id;
    setTimeout(() => {
      view?.command("respond", {
        id,
        value: {
          type: "wikiLink",
          attrs: { target: title, heading: null, blockId: null, alias: null },
        },
      });
    }, 400);
  }
}

// A save 0.4 s after the last change, as the phone app does: what `changes()` would send.
let saveTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const changes = session.changes();
    if (!changes) return;
    const json = JSON.stringify(changes);
    const whole = JSON.stringify(session.state.doc.toJSON()).length;
    saving.replaceChildren();
    const line = (text: string) => {
      const item = document.createElement("li");
      item.textContent = text;
      saving.append(item);
    };
    line(`${json.length} bytes instead of the whole document's ${whole}`);
    for (const { from, to, nodes } of changes.replacements) {
      const types = (nodes as { type: string }[]).map((node) => node.type).join(", ");
      line(
        to > from
          ? `blocks ${from}–${to - 1} replaced by ${nodes.length ? types : "nothing"}`
          : `inserted at ${from}: ${types}`,
      );
    }
    line(`${changes.count} top-level blocks now`);
  }, 400);
}

let finding = false;
function find() {
  const word = findBox.value;
  const found: DecorationSpec[] = [];
  if (word) {
    const lower = word.toLowerCase();
    session.state.doc.descendants((node, pos) => {
      const text = node.text?.toLowerCase() ?? "";
      for (let at = text.indexOf(lower); at >= 0; at = text.indexOf(lower, at + 1)) {
        found.push({
          id: `m${found.length}`,
          type: "match",
          from: pos + at,
          to: pos + at + word.length,
        });
      }
    });
  }
  finding = true;
  view?.decorate("find", found);
  finding = false;
  document.querySelector("#matches")!.textContent = word ? `${found.length} found` : "";
}
findBox.addEventListener("input", find);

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
  for (const request of update.requests) host(request);
  if (update.patches.length || update.reset) scheduleSave();
  // New text may hold new matches; the decorations already follow the old ones.
  if (intent && findBox.value && intent.type !== "select" && !finding) queueMicrotask(find);
  if (intent?.type === "select" && !update.patches.length && !update.requests.length) return;
  if (!intent && finding) return;

  const item = document.createElement("li");
  const head = document.createElement("div");
  head.className = intent ? "intent" : "intent remote";
  if (!intent) head.textContent = "from elsewhere (transact or decorations)";
  else if (intent.type === "edit") {
    head.textContent = `edit ${intent.applied ? "(already shown)" : "(asked of the engine)"} ${clip(intent.text)}${intent.composing ? " composing" : ""}`;
  } else if (intent.type === "command") head.textContent = `command ${intent.name}`;
  else if (intent.type === "key")
    head.textContent = `key ${intent.key}${update.handled ? "" : " (not handled)"}`;
  else if (intent.type === "delete") head.textContent = `delete ${intent.direction} ${intent.unit}`;
  else if (intent.type === "event") head.textContent = `event ${intent.name}`;
  else if (intent.type === "paste") head.textContent = `paste${intent.html ? " (HTML)" : ""}`;
  else head.textContent = intent.type;
  item.append(head);
  const lines = update.reset ? ["reset: the whole document"] : update.patches.map(describe);
  for (const request of update.requests) {
    const what =
      request.type === "host"
        ? `${request.name} ${JSON.stringify(request.payload ?? null)}`
        : `openLink ${JSON.stringify(request.attrs)}`;
    lines.push(`request ${what}`);
  }

  if (update.selection?.blocks) lines.push("blocks selected");
  if (update.selection?.cells) lines.push("cells selected");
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
  stopCollaborator();
  slowest = 0;
  quiet = 0;
  sent = 0;
  log.innerHTML = "";
  saving.innerHTML = "";
  const doc = parse(markdown).doc;
  const start = performance.now();
  session = new Session({ ...preset, schema, doc, mac });
  view = new DomView(editor, session, onExchange);
  Object.assign(window, { plume: { session, view } });
  const item = document.createElement("li");
  item.textContent = `opened ${session.blocks.length} blocks in ${(performance.now() - start).toFixed(1)} ms (engine and drawing)`;
  log.prepend(item);
  showFormat(session.snapshot().format);
  if (findBox.value) find();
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

// Someone else typing at the end of the document, the way a Yjs binding would deliver it, with
// their caret and name as a "presence" decoration.
const WORDS = " Meanwhile someone else keeps writing at the end of this page.".split("");
let typing: ReturnType<typeof setInterval> | null = null;
let letter = 0;
const collaborator = document.querySelector<HTMLButtonElement>("#collaborator")!;
function stopCollaborator() {
  if (!typing) return;
  clearInterval(typing);
  typing = null;
  collaborator.textContent = "Start a collaborator";
  view?.decorate("presence", []);
}
collaborator.addEventListener("click", () => {
  if (typing) return stopCollaborator();
  collaborator.textContent = "Stop the collaborator";
  typing = setInterval(() => {
    const { doc } = session.state;
    const last = doc.lastChild;
    if (!last?.isTextblock) return;
    session.transact(
      session.state.tr.insertText(WORDS[letter++ % WORDS.length]!, doc.content.size - 1),
    );
    const at = session.state.doc.content.size - 1;
    view?.decorate("presence", [
      { id: "ana", type: "caret", from: at, to: at, attrs: { name: "Ana" } },
    ]);
  }, 180);
});
document.querySelector("#long")!.addEventListener("click", () => load(long()));
document.querySelector("#sample")!.addEventListener("click", () => load(SAMPLE));

if (new URLSearchParams(location.search).has("replay")) installReplay(editor);
else load(SAMPLE);
