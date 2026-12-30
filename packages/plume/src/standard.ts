import { chains, keys, rule, step, withGrid } from "./definition/build";
import type { Definition, Step } from "./definition/format";
import { fitDefinition } from "./definition/load";
import type { Behaviour } from "./definition/load";
import { STANDARD_ROLES } from "./names";
import { standardSchema } from "./schema";

const mark = (name: string) => step("toggleMark", { mark: name });
const paragraph = step("setBlock", { node: "paragraph" });
const heading = (level: unknown) => step("toggleBlock", { node: "heading", attributes: { level } });
const level = { arg: "level", type: "integer", min: 1, max: 6, or: 1 };
const codeBlock = step("toggleBlock", { node: "codeBlock" });
const quote = step("toggleWrap", { node: "blockquote" });
const list = (name: string, item: string) => step("toggleList", { list: name, item });
const bulletList = list("bulletList", "listItem");
const orderedList = list("orderedList", "listItem");
const taskList = list("taskList", "taskItem");
const items = (name: string): Step[] =>
  ["listItem", "taskItem"].map((item) => step(name, { item }));
const text = (arg: string) => ({ arg, type: "string", or: null });

export type Tables = "object" | "grid";

// TipTap's StarterKit with task lists, highlight and tables: its nodes, by the names it gives them.
// A schema has them all, or only some.
export function standardBehaviour(tables: Tables = "object"): Behaviour {
  const definition: Behaviour = {
    plume: 1,
    name: "standard",
    roles: STANDARD_ROLES,
    blocks: {
      heading: { tier: "text", placeholder: { join: ["Heading ", { attr: "level" }] } },
      bulletList: { tier: "container", style: { indent: 1 } },
      orderedList: { tier: "container", style: { indent: 1 } },
      taskList: { tier: "container", style: { indent: 1 } },
      listItem: {
        tier: "container",
        style: {
          marker: [{ in: "orderedList", kind: "number", from: "start" }, { kind: "bullet" }],
        },
      },
      taskItem: {
        tier: "container",
        style: { marker: [{ kind: "checkbox", checked: "checked" }] },
        on: { toggle: step("toggleAttribute", { attribute: "checked" }) },
      },
      blockquote: { tier: "container", style: { bar: true } },
      horizontalRule: { tier: "atom", view: { kind: "rule" }, label: "Divider" },
      image: {
        tier: "atom",
        view: { kind: "image", src: { attr: "src" }, alt: { attr: "alt" } },
        label: { attr: "alt", or: "Image" },
      },
      table: {
        tier: "atom",
        view: { builtin: "table" },
        label: "Table",
        on: { editCell: step("editCell") },
      },
    },
    rules: [
      rule("heading", "textblock", /^(#{1,6})\s$/, {
        node: "heading",
        attributes: { level: { group: 1, as: "length" } },
      }),
      rule("taskList", "wrap", /^\s*\[[ x]?\]\s$/, { node: "taskList" }),
      rule("bulletList", "wrap", /^\s*[-+*]\s$/, { node: "bulletList" }),
      rule("orderedList", "wrap", /^(\d+)\.\s$/, {
        node: "orderedList",
        attributes: { start: { group: 1, as: "integer" } },
        continues: "start",
      }),
      rule("blockquote", "wrap", /^\s*>\s$/, { node: "blockquote" }),
      rule("codeBlock", "textblock", /^```([A-Za-z0-9+#-]*)\s$/, {
        node: "codeBlock",
        attributes: { language: { group: 1 } },
      }),
      rule("bold", "mark", /(?:^|\s)(\*\*([^*\s][^*]*)\*\*)$/, { mark: "bold" }),
      rule("italic", "mark", /(?:^|[^*])(\*([^*\s][^*]*)\*)$/, { mark: "italic" }),
      rule("strike", "mark", /(?:^|\s)(~~([^~\s][^~]*)~~)$/, { mark: "strike" }),
      rule("highlight", "mark", /(?:^|\s)(==([^=\s][^=]*)==)$/, { mark: "highlight" }),
      rule("code", "mark", /(?:^|[^`])(`([^`]+)`)$/, { mark: "code" }),
    ],
    commands: chains({
      bold: mark("bold"),
      italic: mark("italic"),
      strike: mark("strike"),
      code: mark("code"),
      highlight: mark("highlight"),
      link: step("setLink", { mark: "link", href: { arg: "href" } }),
      paragraph,
      heading: heading(level),
      codeBlock,
      // The `/` menu's: these set the block type, where the keys toggle it.
      setParagraph: step("setBlockClearing", { node: "paragraph" }),
      setHeading: step("setBlockClearing", { node: "heading", attributes: { level } }),
      setCodeBlock: step("setBlockClearing", {
        node: "codeBlock",
        attributes: { language: { arg: "language", type: "string" } },
      }),
      insertTable: "insertTable",
      insertImage: step("insertNode", {
        node: "image",
        attributes: {
          src: { arg: "src", type: "string", required: "filled" },
          alt: text("alt"),
          title: text("title"),
        },
      }),
      bulletList,
      orderedList,
      taskList,
      blockquote: quote,
      horizontalRule: step("insertBlock", { node: "horizontalRule" }),
      indent: items("sinkItem"),
      outdent: items("liftItem"),
      undo: "undo",
      redo: "redo",
      selectAll: "selectAll",
    }),
    keys: keys({
      Escape: "selectBlock",
      "Shift-ArrowUp": step("extendBlocks", { direction: "up" }),
      "Shift-ArrowDown": step("extendBlocks", { direction: "down" }),
      ArrowUp: step("moveBlockSelection", { direction: "up" }),
      ArrowDown: step("moveBlockSelection", { direction: "down" }),
      Enter: [
        "enterBlocks",
        "newlineInCode",
        step("splitItem", { item: "listItem" }),
        step("splitItem", { item: "taskItem", attributes: { checked: false } }),
        "createParagraphNear",
        "liftEmptyBlock",
        "splitBlock",
      ],
      // TipTap's hard break leaves a code block first.
      "Shift-Enter": ["enterBlocks", "exitCode", "lineBreak"],
      "Mod-Backspace": "deleteBlocks",
      "Mod-Delete": "deleteBlocks",
      Backspace: ["deleteBlocks", "deleteSelection", "joinBackward", "selectNodeBackward"],
      Delete: [
        "deleteBlocks",
        "deleteSelection",
        "deleteEmptyBlock",
        "joinForward",
        "selectNodeForward",
      ],
      Tab: items("sinkItem"),
      "Shift-Tab": items("liftItem"),
      "Mod-b": mark("bold"),
      "Mod-i": mark("italic"),
      "Mod-Shift-s": mark("strike"),
      "Mod-e": mark("code"),
      "Mod-Shift-h": mark("highlight"),
      "Mod-z": "undo",
      "Mod-Shift-z": "redo",
      "Mod-y": "redo",
      "Mod-a": "selectAll",
      "Mod-Alt-0": paragraph,
      "Mod-Shift-7": orderedList,
      "Mod-Shift-8": bulletList,
      "Mod-Shift-9": taskList,
      "Mod-Shift-b": quote,
      "Mod-Alt-c": codeBlock,
      "Mod-Alt-1": heading(1),
      "Mod-Alt-2": heading(2),
      "Mod-Alt-3": heading(3),
      "Mod-Alt-4": heading(4),
      "Mod-Alt-5": heading(5),
      "Mod-Alt-6": heading(6),
    }),
    track: [
      "bold",
      "italic",
      "strike",
      "code",
      "highlight",
      "bulletList",
      "orderedList",
      "taskList",
      "blockquote",
      "codeBlock",
      "indent",
      "outdent",
    ],
    always: [],
    paste: [],
    decorations: [
      { group: "find", by: "engine" },
      { group: "placeholder", by: "engine" },
      { group: "syntax", by: "host", node: "codeBlock", language: "language" },
    ],
  };
  return tables === "grid" ? withGrid(definition) : definition;
}

// The whole document, for `standardSchema` or another with nodes of these names.
export const standardDefinition = (schema = standardSchema, tables?: Tables): Definition =>
  fitDefinition(standardBehaviour(tables), schema);
