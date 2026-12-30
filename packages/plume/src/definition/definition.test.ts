import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { fileName, record, STANDARD } from "../../test/conformance";
import type { AuthoredScript, Suite } from "../../test/conformance";
import { SCRIPTS } from "../../test/conformance-scripts";
import { documents } from "../../test/documents";
import { expectInStep } from "../../test/open";
import { ReferenceView } from "../../test/view";
import { htmlClipboard } from "../html/index";
import { loadDefinition, PlumeDefinitionError, Session, standardDefinition } from "../index";
import type { Definition } from "../index";
import { MARK_ROLES, NODE_ROLES } from "../names";
import { ALWAYS, EVENTS, PASTE, RULES, STEPS, VIEWS } from "./registry";
import { parseDefinition, readDefinition } from "./schema";
import { TEXTS } from "./values";

const DIR = join(import.meta.dir, "../..");
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function issuesOf(run: () => unknown) {
  try {
    run();
  } catch (error) {
    if (error instanceof PlumeDefinitionError)
      return error.issues.map(({ path, message }) => `${path}: ${message}`);
    throw error;
  }
  return [];
}

test("definitions/ holds what the builders make, and it is JSON all through", async () => {
  for (const [name, document] of Object.entries(documents())) {
    expect(copy(document)).toEqual(document);
    expect(await Bun.file(join(DIR, "definitions", name)).json()).toEqual(document);
  }
  for (const tables of ["object", "grid"] as const) {
    const definition = standardDefinition(undefined, tables);
    expect(parseDefinition(copy(definition))).toEqual(definition);
  }
});

describe("a definition that cannot be used", () => {
  const cases: [string, (definition: Record<string, any>) => void, string[]][] = [
    ["another version", (d) => (d.plume = 2), ["plume: Invalid input: expected 1"]],
    [
      "a command that is no built-in",
      (d) => (d.commands.bold[0].do = "embolden"),
      ['commands.bold[0].do: there is no built-in "embolden"'],
    ],
    [
      "a parameter that is missing",
      (d) => delete d.commands.bold[0].mark,
      ["commands.bold[0].mark: Invalid input: expected string, received undefined"],
    ],
    [
      "a parameter it does not take",
      (d) => (d.keys[0].do[0].speed = 3),
      ['keys[0].do[0]: Unrecognized key: "speed"'],
    ],
    [
      "nodes, marks and attributes the schema lacks, all at once",
      (d) => {
        d.commands.bold[0].mark = "strong";
        d.rules[0].node = "title";
        d.rules[3].attributes = { from: { group: 1 } };
        d.blocks.taskItem.on.toggle.attribute = "done";
        d.roles.quote = "cite";
      },
      [
        'roles.quote: the schema has no node "cite"',
        'blocks.taskItem.on.toggle.attribute: taskItem has no attribute "done"',
        'commands.bold[0].mark: the schema has no mark "strong"',
        'rules[0].node: the schema has no node "title"',
        'rules[3].attributes.from: orderedList has no attribute "from"',
      ],
    ],
    [
      "a pattern that does not compile, and one that is not tied to the caret",
      (d) => {
        d.rules[0].match = "(";
        d.rules[1].match = "x";
      },
      [
        "rules[0].match: Invalid regular expression: missing )",
        "rules[1].match: a rule's pattern ends in $",
      ],
    ],
    [
      "a schema ProseMirror refuses",
      (d) => (d.schema.nodes[0].content = "nothing+"),
      ["schema: No node type or group 'nothing' found (in content expression 'nothing+')"],
    ],
    [
      "names an object would put in another order, or that content cannot name",
      (d) => {
        d.schema.nodes[1].name = "2";
        d.schema.marks[1].name = "very-bold";
      },
      [
        "schema.nodes[1].name: a name starts with a letter",
        "schema.marks[1].name: a name starts with a letter",
      ],
    ],
    [
      "a node there twice",
      (d) => d.schema.nodes.push(d.schema.nodes[3]),
      ['schema.nodes[14].name: "bulletList" is there twice'],
    ],
    [
      "a rule there twice",
      (d) => d.rules.push(d.rules[0]),
      ['rules[11].name: there is a rule "heading" already'],
    ],
    [
      "a key bound twice",
      (d) => d.keys.push({ key: "Mod-b", only: "apple", do: [{ do: "take" }] }),
      ["keys[34].key: Mod-b is bound already"],
    ],
    [
      "a command tracked that is not there",
      (d) => d.track.push("sparkle"),
      ['track[12]: there is no command "sparkle"'],
    ],
  ];
  test.each(cases)("%s", (_name, change, wanted) => {
    const definition = copy(standardDefinition()) as Record<string, any>;
    change(definition);
    const issues = issuesOf(() => parseDefinition(definition));
    expect(issues).toHaveLength(wanted.length);
    for (const [index, start] of wanted.entries()) expect(issues[index]).toStartWith(start);
  });
});

test("a member written twice in the text is refused, by its path", () => {
  const text = JSON.stringify(standardDefinition());
  expect(readDefinition(text)).toEqual(standardDefinition());
  const twice = text
    .replace('"commands":{', '"commands":{"bold":[{"do":"undo"}],')
    .replace('"level":{"default":1}', '"level":{"default":1,"default":2}');
  expect(issuesOf(() => readDefinition(twice))).toEqual([
    "schema.nodes[2].attrs.level.default: the member is there twice",
    "commands.bold: the member is there twice",
  ]);
  expect(issuesOf(() => readDefinition("{"))).toHaveLength(1);
});

// No name of a node or mark is the engine's own: with others in the schema and the definition, the
// recordings come out the same but for the names.
test("the recordings hold with every node and mark called something else", async () => {
  const original = standardDefinition();
  const { nodes, marks } = original.schema;
  const renamed = new Set(
    [...nodes, ...marks!].map(({ name }) => name).filter((name) => name !== "text"),
  );
  const word = (name: string) => (renamed.has(name) ? `my_${name}` : name);
  // `kind`, `do` and `builtin` are the format's own words.
  const rename = (value: unknown, key = ""): unknown => {
    if (typeof value === "string")
      return ["kind", "do", "builtin", "text"].includes(key) ? value : word(value);
    if (Array.isArray(value)) return value.map((each) => rename(each, key === "blocks" ? "" : key));
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(
      Object.entries(value).map(([name, each]) => [
        ["blocks", "commands"].includes(key) ? word(name) : name,
        rename(each, name),
      ]),
    );
  };
  const definition = {
    ...(rename({ ...original, schema: {} }) as Definition),
    schema: {
      topNode: "my_doc",
      nodes: nodes.map(({ name, content, ...spec }) => ({
        name: word(name),
        ...(typeof content === "string" ? { content: content.replace(/\w+/g, word) } : {}),
        ...spec,
      })),
      marks: marks!.map(({ name, ...spec }) => ({ name: word(name), ...spec })),
    },
  } as Definition;
  const { schema, preset } = loadDefinition(parseDefinition(copy(definition)), { mac: true });
  const suite: Suite = {
    standard: {
      schema,
      preset: () => ({ ...preset, ...htmlClipboard(schema, definition) }),
      definition: () => definition,
      parse: (text) => schema.nodeFromJSON(rename(STANDARD.standard!.parse(text).toJSON())),
    },
  };
  for (const script of SCRIPTS) {
    if (typeof script.doc !== "string") continue;
    const file = Bun.file(join(DIR, "conformance", fileName(script)));
    const held = (await file.json()) as Record<string, unknown>;
    const steps = rename(script.steps) as AuthoredScript["steps"];
    const { name, ...recorded } = record(suite, { ...script, steps });
    const { name: _, ...wanted } = rename(held) as Record<string, unknown>;
    expect({ name, recorded }).toEqual({ name, recorded: wanted as typeof recorded });
  }
}, 60_000);

// Folds, columns of words and a toggle that are nobody's but this test's.
const BOXES: Definition = (() => {
  const standard = standardDefinition();
  const { nodes, marks } = standard.schema;
  return {
    ...standard,
    name: "boxes",
    schema: {
      topNode: "doc",
      nodes: [
        ...nodes,
        {
          name: "box",
          group: "block",
          content: "block+",
          defining: true,
          attrs: { look: { default: "plain" }, shown: { default: null } },
        },
      ],
      marks,
    },
    toggle: { node: "box", attributes: { look: "drawer" } },
    blocks: {
      ...standard.blocks,
      box: {
        tier: "container",
        style: { fill: "info" },
        fold: {
          attribute: "shown",
          values: [["yes", "no"]],
          line: { attribute: "look", is: "drawer" },
        },
        on: { toggle: { do: "toggleFold" }, unfold: { do: "unfold" } },
      },
    },
    commands: {
      ...standard.commands,
      turnInto: [{ do: "turnInto", type: { arg: "type", alone: true } }],
      box: [
        {
          do: "toggleWrapWith",
          node: "box",
          attributes: { shown: { arg: "shown", type: "fold" }, look: "plain" },
        },
      ],
    },
    keys: standard.keys.map((each) =>
      each.key === "Enter" ? { ...each, do: [{ do: "toggleEnter" }, ...each.do] } : each,
    ),
    always: ["trailingParagraph", "caretOutOfFolds"],
  };
})();

test("an app's own container folds, by its own attribute and words", () => {
  const { schema, preset } = loadDefinition(parseDefinition(copy(BOXES)));
  const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
  const session = new Session({ ...preset, schema, doc: { type: "doc", content: [p("one")] } });
  const view = new ReferenceView(session);
  const first = () => session.state.doc.firstChild!;
  const end = { block: view.blocks[0]!.key, offset: 3 };
  view.send({ type: "select", anchor: end, head: end });

  view.send({ type: "command", name: "turnInto", args: "toggle" });
  expect(first().attrs).toEqual({ look: "drawer", shown: "no" });
  view.send({ type: "split" });
  view.type("two");
  expect(session.state.doc.child(1).toJSON()).toEqual({
    type: "box",
    attrs: { look: "drawer", shown: "no" },
    content: [p("two")],
  });
  const box = view.blocks[0]!.containers[0]!;
  expect(box.style).toEqual({ fill: "info", fold: "closed" });
  view.send({ type: "event", key: box.key, name: "toggle" });
  expect(first().attrs.shown).toBe("yes");

  view.send({ type: "command", name: "turnInto", args: "paragraph" });
  view.send({ type: "command", name: "box", args: { shown: "yes" } });
  expect(session.state.doc.child(1).attrs).toEqual({ look: "plain", shown: "yes" });
  expectInStep(session, view);
});

test("a mark's rule takes the delimiters around group 2 where it first is in group 1", () => {
  const standard = standardDefinition();
  const wide = { name: "wide", kind: "mark", match: "(<<([a-z]+)>)$", mark: "bold" };
  const { schema, preset } = loadDefinition({ ...standard, rules: [wide] });
  const session = new Session({ ...preset, schema });
  const view = new ReferenceView(session);
  for (const char of "a <<bc>") view.type(char);
  expect(view.ruled).toBe("wide");
  expect(view.blocks[0]).toMatchObject({
    text: "a bc",
    runs: [{ from: 2, to: 4, marks: [{ type: "bold" }] }],
  });
});

test("SPEC.md names everything a definition may", async () => {
  const spec = await Bun.file(join(DIR, "SPEC.md")).text();
  expect(spec).toContain(`version ${standardDefinition().plume}`);
  const names = [STEPS, RULES, EVENTS, VIEWS, ALWAYS, PASTE, TEXTS].flatMap(Object.keys);
  const missing = [...names, ...NODE_ROLES, ...MARK_ROLES].filter(
    (name) => !spec.includes(`\`${name}\``),
  );
  expect(missing).toEqual([]);
});
