import { fitDefinition, standardBehaviour } from "@lydie/plume";
import type { Behaviour, Definition } from "@lydie/plume";
import { chain, chains, keys, rule, step, withGrid } from "@lydie/plume/build";
import type { Schema } from "prosemirror-model";

// The words a schema keeps a fold in: Markdown's "+" and "-", or the web editor's "open" and
// "closed". Both are read in either; new folds are written so.
export type FoldForm = "markdown" | "editor";

export type LydieDefinitionOptions = {
  fold?: FoldForm;
  tables?: "object" | "grid";
};

// More would leave each column too narrow for text.
export const MAX_COLUMNS = 5;
export const TOGGLE_KIND = "toggle";

const PAIRS: Record<FoldForm, [open: string, closed: string]> = {
  markdown: ["+", "-"],
  editor: ["open", "closed"],
};

const standard = standardBehaviour();

const up = { direction: "up" };
const down = { direction: "down" };
const items = (name: string) => ["listItem", "taskItem"].map((item) => step(name, { item }));
const alone = (arg: string, more = {}) => ({ arg, alone: true, ...more });

const heading = (level: unknown) => step("switchBlock", { node: "heading", attributes: { level } });
const codeBlock = step("switchBlock", { node: "codeBlock" });
const bulletList = step("switchList", { list: "bulletList", item: "listItem" });
const orderedList = step("switchList", { list: "orderedList", item: "listItem" });
const taskList = step("switchList", { list: "taskList", item: "taskItem" });
const blockquote = step("switchWrap", { node: "blockquote" });
const lineIntoPage = step("lineIntoPage", { request: "createSubPage" });
const activateBlock = [
  step("openNode", { node: "wikiLink", where: "selected" }),
  step("toggleAttribute", { node: "taskItem", attribute: "checked" }),
  step("openNode", { node: "wikiLink", where: "beside" }),
  "toggleFold",
  // Always taken, so it never becomes a line break.
  "take",
];
const callout = {
  kind: alone("kind"),
  title: { arg: "title" },
  fold: { arg: "fold", type: "fold" },
};

const commands: Definition["commands"] = {
  ...standard.commands,
  ...chains({
    heading: heading({ arg: "level", type: "integer", min: 1, max: 6, or: 1 }),
    codeBlock,
    bulletList,
    orderedList,
    taskList,
    blockquote,
    horizontalRule: step("insertBlockAtLine", { node: "horizontalRule" }),
    indent: ["indentIntoToggle", ...items("sinkItem")],
    outdent: ["outdentFromToggle", ...items("liftItem")],
    turnInto: step("turnInto", { type: alone("type") }),
    turnIntoText: "turnIntoText",
    toggleFoldableCallout: "toggleToggle",
    toggleAllCallouts: "toggleAllFolds",
    duplicateBlock: "duplicateBlock",
    moveBlock: step("moveBlock", { direction: alone("direction") }),
    activateBlock,
    // For a web host, by ProseMirror positions: a click under a container's last block, a
    // Shift-click with blocks selected, a fold button drawn by the host.
    lineAt: "lineAt",
    extendBlocks: "extendBlocksTo",
    setFold: "setFold",
    editLink: step("editLink", { mark: "link" }),
    callout: step("toggleWrapWith", { node: "callout", attributes: callout }),
    setCallout: step("wrapIn", { node: "callout", attributes: callout }),
    unsetCallout: step("liftFrom", { node: "callout" }),
    turnIntoPage: lineIntoPage,
    insertSubPage: step("insertPage", {
      request: "createSubPage",
      title: alone("title", { type: "string", or: "" }),
    }),
    respond: "respond",
    insertWikiLink: step("insertReference", { node: "wikiLink" }),
    insertEmbed: step("insertReference", { node: "embed", whole: true }),
    insertEmbeds: step("insertReferences", { node: "embed" }),
    insertMathInline: step("insertNode", {
      node: "mathInline",
      text: alone("latex", { type: "string" }),
    }),
    mathBlock: step("setBlock", { node: "mathBlock" }),
    insertFootnoteReference: step("insertNode", {
      node: "footnoteReference",
      attributes: { label: alone("label", { type: "string", required: true }) },
    }),
    directive: step("wrapIn", {
      node: "directive",
      attributes: { name: alone("name"), attrs: { arg: "attrs", or: {} } },
    }),
    insertColumns: step("insertColumns", {
      count: alone("count", { type: "number", or: 2 }),
      max: MAX_COLUMNS,
    }),
  }),
};

// Notion's block types by digit; 4 to 6 replace H4 to H6, which stay typed as `####`.
const digits = [
  "turnIntoText",
  heading(1),
  heading(2),
  heading(3),
  [taskList, "take"],
  [bulletList, "take"],
  [orderedList, "take"],
  "toggleToggle",
  codeBlock,
  lineIntoPage,
];

// What the standard key does after the step for selected blocks, which comes first here too.
const standardKey = (name: string) =>
  standard.keys.find(({ key }) => key === name)!.do.filter((each) => each.do !== "deleteBlocks");

const bindings: Record<string, Parameters<typeof chain>[0]> = {
  Enter: ["toggleEnter", "codeBlockExit", ...standardKey("Enter")],
  Backspace: [
    "deleteBlocks",
    "toggleBackspace",
    "backspaceAfterFold",
    "codeBlockBackspace",
    "listBackspace",
    "quoteBackspace",
    "clearFirstBlock",
    ...standardKey("Backspace"),
  ],
  Delete: [
    "deleteBlocks",
    "deleteAtFoldEdge",
    "hoistBranchingList",
    "listDelete",
    ...standardKey("Delete"),
  ],
  Tab: ["indentBlocks", "indentIntoToggle", "indent"],
  "Shift-Tab": [
    "outdentBlocks",
    "outdentFromToggle",
    "outdent",
    step("liftItem", { item: "taskItem" }),
    step("liftItem", { item: "listItem" }),
  ],
  ArrowDown: [
    step("moveBlockSelection", down),
    "lineBelow",
    "codeBlockArrowDown",
    step("arrowPastFolds", down),
  ],
  ArrowUp: [step("moveBlockSelection", up), "codeBlockArrowUp", step("arrowPastFolds", up)],
  ArrowRight: [step("lineBelow", { atEnd: true }), step("arrowPastFolds", { direction: "right" })],
  ArrowLeft: step("arrowPastFolds", { direction: "left" }),
  "Mod-Shift-7": orderedList,
  "Mod-Shift-8": bulletList,
  "Mod-Shift-9": taskList,
  "Mod-Shift-b": blockquote,
  "Mod-Alt-c": codeBlock,
  "Mod-Enter": activateBlock,
  "Mod-k": step("editLink", { mark: "link" }),
  "Mod-d": "duplicateBlock",
  "Mod-Shift-ArrowUp": step("moveBlock", up),
  "Mod-Shift-ArrowDown": step("moveBlock", down),
  "Mod-Alt-t": "toggleAllFolds",
  "Mod-a": ["selectBlockText", "selectAll"],
  ...Object.fromEntries(digits.map((bound, digit) => [`Mod-Alt-${digit}`, bound])),
};

const allKeys: Definition["keys"] = [
  ...standard.keys.filter(({ key }) => !(key in bindings)),
  ...keys(bindings),
  // Notion's Ctrl+Shift digits off macOS; on a Mac the web leaves Ctrl-Shift alone.
  ...digits.slice(0, 7).map((bound, digit) => ({
    key: `Ctrl-Shift-${digit}`,
    only: "other" as const,
    do: chain(bound),
  })),
];

const group = (index: number, more = {}) => ({ group: index, ...more });
const link = [
  { attribute: "target", data: "target", or: "", always: true as const },
  { attribute: "heading", data: "heading" },
  { attribute: "blockId", data: "block-id" },
  { attribute: "alias", data: "alias" },
];
const label = [{ attribute: "label", data: "label", or: "" }];
const source = { kind: "text", text: { attr: "source" }, style: "mono" } as const;

const rules: Definition["rules"] = [
  rule("quotationMark", "wrap", /^\s*["“]\s$/, { node: "blockquote" }),
  rule("strikeTilde", "mark", /(?:^|\s)(~(?![\s~])([^~]+)(?<!\s)~)$/, { mark: "strike" }),
  rule("heading", "textblock", /^(#{1,6})\s$/, {
    node: "heading",
    attributes: { level: group(1, { as: "length" }) },
  }),
  rule("bulletList", "wrap", /^\s*([-+*])\s$/, { node: "bulletList" }),
  rule("orderedList", "wrap", /^(\d+)\.\s$/, {
    node: "orderedList",
    attributes: { start: group(1, { as: "integer" }) },
    continues: "start",
  }),
  // Wrapping in the item, not the list, so `[x] ` can tick it; the web never joins the new list
  // to one before it.
  rule("taskItem", "wrap", /^\s*(\[([( |x])?\])\s$/, {
    node: "taskItem",
    attributes: { checked: group(2, { is: "x" }) },
  }),
  rule("blockquote", "wrap", /^\s*>\s$/, { node: "blockquote" }),
  rule("codeBlock", "textblock", /^```([a-z]+)?[\s\n]$/, {
    node: "codeBlock",
    attributes: { language: group(1) },
  }),
  rule("codeBlockTildes", "textblock", /^~~~([a-z]+)?[\s\n]$/, {
    node: "codeBlock",
    attributes: { language: group(1) },
  }),
  // `—-` is `---` after a keyboard's smart dashes.
  rule("horizontalRule", "rule", /^(?:---|—-|___\s|\*\*\*\s)$/, { node: "horizontalRule" }),
  // Typed as `> [!note] `: the quote becomes the callout.
  rule("callout", "convert", /^\[!([\w-]+)\]([+-])?\s$/, {
    node: "callout",
    from: "blockquote",
    attributes: {
      kind: group(1, { as: "lowercase" }),
      title: null,
      fold: group(2, { as: "fold" }),
    },
  }),
  rule("mathBlock", "textblock", /^\$\$\s$/, { node: "mathBlock" }),
  rule("footnoteDefinition", "wrap", /^\[\^([^\]\s]+)\]:\s$/, {
    node: "footnoteDefinition",
    attributes: { label: group(1) },
  }),
  rule("directive", "wrap", /^:::([\w-]+)\s$/, {
    node: "directive",
    attributes: { name: group(1), attrs: {} },
  }),
  rule("bold", "mark", /(?:^|\s)(\*\*(?!\s+\*\*)((?:[^*]+))\*\*(?!\s+\*\*))$/, { mark: "bold" }),
  rule("boldUnderscores", "mark", /(?:^|\s)(__(?!\s+__)((?:[^_]+))__(?!\s+__))$/, { mark: "bold" }),
  rule("italic", "mark", /(?:^|\s)(\*(?!\s+\*)((?:[^*]+))\*(?!\s+\*))$/, { mark: "italic" }),
  rule("italicUnderscores", "mark", /(?:^|\s)(_(?!\s+_)((?:[^_]+))_(?!\s+_))$/, { mark: "italic" }),
  rule("strike", "mark", /(?:^|\s)(~~(?!\s+~~)((?:[^~]+))~~(?!\s+~~))$/, { mark: "strike" }),
  rule("highlight", "mark", /(?:^|\s)(==(?!\s+==)((?:[^=]+))==(?!\s+==))$/, { mark: "highlight" }),
  rule("code", "mark", /(?:^|[^`])(`([^`]+)`)$/, { mark: "code" }),
  // Not after `!`: that is an embed.
  rule("wikiLink", "replace", /(?<!!)\[\[([^[\]]+)\]\]$/, { node: "wikiLink", reference: 1 }),
  rule("embed", "replaceBlock", /^!\[\[([^[\]]+)\]\]$/, { node: "embed", reference: 1 }),
  // Pandoc's rule: no space just inside the dollars, which keeps "$5 and $10" as text.
  rule("mathInline", "replace", /(?:^|[^$\\])(\$([^\s$](?:[^$]*[^\s$])?)\$)$/, {
    node: "mathInline",
    range: 1,
    text: 2,
  }),
  // Not at the start of a block, where `[^1]: ` begins a definition.
  rule("footnoteReference", "replace", /(?<=.)\[\^([^\]\s]+)\]$/, {
    node: "footnoteReference",
    attributes: { label: group(1) },
  }),
  // The last word before the white space typed: TipTap's autolink, whose white space this is.
  rule(
    "link",
    "autolink",
    /([^\0- \xA0\u1680\u180E\u2000-\u2029\u205F\u3000\uFFFC]+)[\0- \xA0\u1680\u180E\u2000-\u2029\u205F\u3000\uFFFC]*[\0- \xA0\u1680\u180E\u2000-\u2029\u205F\u3000]$/,
    { mark: "link", not: "code" },
  ),
  // TipTap's Image rule: `![alt](src "title")`.
  rule("image", "replace", /(?:^|\s)(!\[(.+|:?)]\((\S+)(?:(?:\s+)["'](\S+)["'])?\))$/, {
    node: "image",
    range: 1,
    attributes: { src: group(3), alt: group(2, { or: "" }), title: group(4) },
  }),
];

const blocks = (fold: FoldForm): Definition["blocks"] => ({
  ...standard.blocks,
  image: {
    tier: "atom",
    view: { kind: "image", src: { attr: "src" }, alt: { builtin: "imageAlt", attr: "alt" } },
    label: { builtin: "imageAlt", attr: "alt", or: "Image" },
  },
  callout: {
    tier: "container",
    style: {
      fill: {
        attr: "kind",
        map: { note: "info", tip: "success", warning: "warning", danger: "danger" },
        else: "neutral",
      },
      title: { attr: "title" },
    },
    fold: {
      attribute: "fold",
      values: [PAIRS[fold], PAIRS[fold === "editor" ? "markdown" : "editor"]],
      line: { attribute: "kind", is: TOGGLE_KIND },
    },
    on: { toggle: step("toggleFold"), unfold: step("unfold") },
    html: {
      tag: "div",
      type: "callout",
      attributes: [
        { attribute: "kind", data: "kind", or: "note" },
        { attribute: "title", data: "title" },
        { attribute: "fold", data: "fold", as: "fold" },
      ],
      content: "data-callout-content",
      caption: {
        data: "data-callout-title",
        text: { attr: "title", or: { attr: "kind", as: "capitalised" } },
      },
    },
  },
  columnList: { tier: "container", html: { tag: "div", type: "column-list" } },
  column: {
    tier: "container",
    style: { column: { width: "width" } },
    html: {
      tag: "div",
      type: "column",
      attributes: [{ attribute: "width", data: "width", as: "number" }],
    },
  },
  wikiLink: {
    tier: "atom",
    view: { kind: "pill", text: { builtin: "referenceLabel" }, tone: "link" },
    label: { join: ["Link to ", { builtin: "referenceLabel" }] },
    html: {
      tag: "a",
      type: "wiki-link",
      attributes: link,
      text: { builtin: "referenceLabel" },
    },
  },
  embed: {
    tier: "atom",
    view: { builtin: "fileEmbed" },
    label: { builtin: "fileEmbedLabel" },
    html: {
      tag: "div",
      type: "embed",
      attributes: link,
      text: { join: ["![[", { builtin: "referenceSource" }, "]]"] },
    },
  },
  footnoteReference: {
    tier: "atom",
    view: { kind: "pill", text: { attr: "label" }, tone: "neutral" },
    label: { join: ["Footnote ", { attr: "label" }] },
    html: {
      tag: "sup",
      type: "footnote-reference",
      attributes: label,
      text: { attr: "label" },
    },
  },
  footnoteDefinition: {
    tier: "container",
    html: { tag: "div", type: "footnote-definition", attributes: label, content: "" },
  },
  directive: {
    tier: "container",
    html: {
      tag: "div",
      type: "directive",
      attributes: [
        { attribute: "name", data: "name", or: "" },
        { attribute: "attrs", data: "attrs", as: "json", or: {} },
      ],
      content: "data-directive-content",
    },
  },
  mathInline: {
    tier: "atom",
    view: { kind: "text", text: { content: true }, style: "mono" },
    label: { content: true },
    html: { tag: "span", type: "math-inline" },
  },
  mathBlock: { tier: "text", html: { tag: "div", type: "math-block" } },
  rawBlock: {
    tier: "atom",
    view: source,
    label: "Source",
    html: { tag: "div", type: "raw-block", textAttribute: "source", text: { attr: "source" } },
  },
  rawInline: {
    tier: "atom",
    view: source,
    label: "Source",
    html: { tag: "span", type: "raw-inline", textAttribute: "source", text: { attr: "source" } },
  },
});

// How Lydie's blocks look and are edited, without a schema: the web editor's behaviour on top of
// the standard definition's.
export function lydieBehaviour({
  fold = "markdown",
  tables,
}: LydieDefinitionOptions = {}): Behaviour {
  const definition: Behaviour = {
    plume: 1,
    name: "lydie",
    roles: { ...standard.roles, callout: "callout", columnList: "columnList", column: "column" },
    toggle: { node: "callout", attributes: { kind: TOGGLE_KIND } },
    blocks: blocks(fold),
    rules,
    commands,
    keys: allKeys,
    track: standard.track,
    always: ["trailingParagraph", "caretOutOfFolds", "pendingPages", "unusedLineBelow"],
    paste: ["linkOverSelection", "markWritten"],
    decorations: [
      ...standard.decorations,
      { group: "threads", by: "host" },
      { group: "presence", by: "host" },
    ],
  };
  if (tables !== "grid") return definition;
  const grid = withGrid(definition);
  // ArrowDown from a table's last row, the table ending its container, stops in a new line there
  // before the grid's ArrowDown leaves the table.
  const below = (chain: Definition["keys"][number]["do"]) => [
    step("lineBelow"),
    ...chain.filter((each) => each.do !== "lineBelow"),
  ];
  return {
    ...grid,
    keys: grid.keys.map((each) =>
      each.key === "ArrowDown" ? { ...each, do: below(each.do) } : each,
    ),
  };
}

// The whole document: Lydie's blocks on `schema` (Markdown's or a hosted page's).
export function lydieDefinition(
  schema: Schema,
  { name = "lydie", ...options }: LydieDefinitionOptions & { name?: string } = {},
): Definition {
  return fitDefinition({ ...lydieBehaviour(options), name }, schema);
}
