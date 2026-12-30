// Random actions that fit the workspace as it stands. Simple inputs follow the operation's JSON
// Schema, with ids and words from the workspace; those whose parts depend on each other (a value
// and its property's type) are put together here. New rows get ids of their own, so that a
// sequence still names the same things when some of it is taken out.
import { operations } from "@lydie/contract";
import type { AnyOperation, OperationId, PropertyType } from "@lydie/contract";
import { z } from "zod";

import { mintedId } from "../recording.ts";
import type { Action, As, Call, Row, State } from "../recording.ts";
import { AGENT, OTHER_USER, OTHER_WS, WS } from "../seeds.ts";
import type { Random } from "./random.ts";

type Json = Record<string, unknown>;
type Schema = {
  $ref?: string;
  $defs?: Record<string, Schema>;
  id?: string;
  type?: string;
  enum?: unknown[];
  const?: unknown;
  anyOf?: Schema[];
  oneOf?: Schema[];
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: Schema | boolean;
  items?: Schema;
  minItems?: number;
  minimum?: number;
  maximum?: number;
};

const TITLES = [
  "Atlas",
  "atlas",
  "Notes",
  "Roadmap",
  "Missing",
  "Ünïcode",
  "a/b",
  "Twin",
  "Plan.md",
  "7",
];
const NAMES = ["Status", "Labels", "Due", "Points", "Name", "Client", "New one", "status"];
const KEYS = ["tags", "status", "Labels", "Estimate", "about", "a.b", 'q"q', "b\\s", "Client"];
const WORDS = ["map", "red", "blue", "Done", "high", "x", "[[Atlas]]", "[[Missing]]", "é"];
const MARKDOWN = [
  "",
  "plain",
  "[[Atlas]] and [[Missing#Part|there]]",
  "# Head\n\nText ^one\n\nMore ^one\n",
  "![[map.png]] [up](../Roadmap.md) [[Notes#^one]]",
  "The atlas, the map and the roadmap.\n",
  "- a\n- b [[Twin]]\n",
  "`[[Not]]` [[a/b]] [[ünïcode]]",
];
const EXPRESSIONS = [
  "Estimate * 2",
  "file.name",
  "Labels.length",
  'if(Status == "Done", 1, 0)',
  "1 +",
];
const OPTIONS = ["red", "blue", "green", "Done", "Not started", "a, b"];
const TYPES: PropertyType[] = [
  "text",
  "number",
  "select",
  "multiSelect",
  "status",
  "date",
  "checkbox",
  "url",
  "person",
  "files",
  "relation",
  "rollup",
  "formula",
  "uniqueId",
  "createdTime",
  "updatedBy",
  "button",
];
const DAYS = ["2027-01-05", "2027-02-01", "2026-12-31T10:00", "2027-01-05/2027-01-09"];

const QUERIES = Object.values(operations)
  .filter((op) => op.kind === "query" && op.id !== "workspace.export")
  .map((op) => op.id);
const COMPUTED = new Set([
  "title",
  "rollup",
  "formula",
  "createdTime",
  "updatedTime",
  "createdBy",
  "updatedBy",
  "button",
]);

// How often each change is tried; the rest once.
const WEIGHTS: Partial<Record<OperationId, number>> = {
  "doc.create": 7,
  "doc.move": 6,
  "doc.rename": 4,
  "doc.updateBody": 8,
  "doc.setProperties": 4,
  "doc.delete": 5,
  "doc.restore": 4,
  "doc.purge": 3,
  "thread.create": 2,
  "database.updateOption": 4,
  "database.create": 3,
  "database.addProperty": 5,
  "database.createRow": 5,
  "database.setValues": 6,
  "database.writeRows": 3,
  "database.updateProperty": 3,
  "database.changePropertyType": 2,
  "database.update": 2,
  "template.install": 0.1,
  "workspace.export": 0,
  "trash.empty": 0.5,
};
const CHANGES = Object.values(operations)
  .filter((op) => op.kind === "mutation")
  .map((op) => [WEIGHTS[op.id] ?? 1, op.id] as const);

const schemas = new Map<string, Schema>();
function schemaOf(id: OperationId): Schema {
  let schema = schemas.get(id);
  if (!schema) {
    schema = z.toJSONSchema((operations[id] as AnyOperation).input, {
      io: "input",
      unrepresentable: "any",
    }) as Schema;
    schemas.set(id, schema);
  }
  return schema;
}

export class ActionSource {
  private made = 0;
  private last = "";
  private world!: Required<State>;

  constructor(private random: Random) {}

  // A session's changes, undo and time apart, one operation or a few together.
  next(world: Required<State>): Action {
    this.world = world;
    const { random } = this;
    return random.weighted<() => Action>([
      [70, () => ({ ...this.change(), ...this.as() })],
      [16, () => this.query()],
      [8, () => ({ do: "undo" })],
      [5, () => ({ do: "redo" })],
      [7, () => ({ do: "wait", ms: random.pick([1, 59_000, 60_000, 400_000, 86_400_000]) })],
      [
        4,
        () => ({
          do: "transaction",
          label: "Together",
          operations: [this.change(), this.change()].map(({ operation, input }) => ({
            operation,
            input,
          })),
        }),
      ],
    ])();
  }

  // Two people: one whose changes are undone, and one who changes things in between, often the same.
  nextOfTwo(world: Required<State>): Action {
    this.world = world;
    const { random } = this;
    const other: As = { actor: OTHER_USER, history: false };
    const change = random.weighted(CHANGES);
    const undoable = (operations[change] as AnyOperation).undo === "inverse";
    const mine = (as?: As) => {
      const call = this.call(change);
      if (undoable) this.lastOfOne = call;
      return { ...call, ...(undoable ? (as ? { as } : {}) : { as: other }) };
    };
    return random.weighted<() => Action>([
      [36, () => mine()],
      [8, () => mine({ coalesce: "typing" })],
      [12, () => ({ ...this.call(change), as: other })],
      [16, () => ({ ...this.again(), as: other })],
      [22, () => ({ do: "undo" })],
      [8, () => ({ do: "redo" })],
      [10, () => this.tidied()],
      [4, () => this.build()],
    ])();
  }

  // What a folder does to pages after a change: an empty text, a title its files can have.
  private tidied(): Action {
    const as: As = {
      actor: { type: "system", id: "file-bridge" },
      history: false,
      tidies: true,
    };
    const live = this.world.documents.filter((doc) => !doc.deletedAt);
    if (live.length === 0) return { do: "wait", ms: 1 };
    const texts = new Set(this.world.bodies.map(({ id }) => id));
    // The newest ones most: they are what an undo is about.
    const doc = this.random.chance(0.7) ? live.at(-1)! : this.random.pick(live);
    const input = texts.has(doc.id)
      ? {
          id: doc.id,
          title: `${
            String(doc.title)
              .replace(/[^\p{L}\p{N}]+/gu, " ")
              .trim() || "Untitled"
          }`,
        }
      : { id: doc.id, markdown: "" };
    return {
      do: "execute",
      operation: "title" in input ? "doc.rename" : "doc.updateBody",
      input,
      as,
    };
  }

  // A pasted table or a starter: collections with properties, a relation and pages, in one step.
  private build(): Action {
    const id = () => mintedId(900_000 + ++this.made);
    const [one, two, points, project] = [id(), id(), id(), id()];
    const workspaceId = "ws1";
    const row = (databaseId: string, values: Json = {}) => ({
      operation: "database.createRow",
      input: {
        databaseId,
        id: id(),
        title: this.random.pick(["Ada", "This / that", "Ken"]),
        values,
      },
    });
    const first = row(one);
    return {
      do: "transaction",
      label: "Build",
      operations: [
        { operation: "database.create", input: { workspaceId, id: one, title: "Projects" } },
        {
          operation: "database.changeSchema",
          input: { databaseId: one, add: [{ name: "Due", type: "date" }] },
        },
        {
          operation: "database.addProperty",
          input: { databaseId: one, id: points, name: "Points", type: "number" },
        },
        first,
        row(one, { [points]: 3 }),
        { operation: "database.create", input: { workspaceId, id: two, title: "Tasks" } },
        {
          operation: "database.addProperty",
          input: {
            databaseId: two,
            id: project,
            name: "Project",
            type: "relation",
            reverseName: "Tasks",
            config: { relation: { databaseId: one, twoWay: true, limit: "one" } },
          },
        },
        row(two, { [project]: [first.input.id] }),
      ],
    };
  }

  private lastOfOne: Call | null = null;

  // The first one's last change made anew: the same operation on the same thing, with other values.
  private again() {
    const last = this.lastOfOne;
    if (!last) return this.change();
    const call = this.call(last.operation as OperationId);
    const input = call.input as Json;
    for (const [field, value] of Object.entries(last.input as Json))
      if (
        /^(id|.+Ids?)$/.test(field) &&
        !/^(new|parent|after|before)/.test(field) &&
        field in input
      )
        input[field] = value;
    return call;
  }

  change() {
    return this.call(this.random.weighted(CHANGES));
  }

  private query() {
    return this.call(this.random.chance(0.35) ? "database.query" : this.random.pick(QUERIES));
  }

  private as(): { as?: As } {
    if (this.random.chance(0.75)) return {};
    return {
      as: this.random.pick<As>([
        { actor: AGENT, session: "s1", stack: "agent" },
        { actor: AGENT, session: "s2", stack: "agent" },
        // Undo runs as the window's own person, who may not undo what only its author may do.
        { actor: OTHER_USER, history: false },
        { actor: { type: "system", id: "file-bridge" }, history: false },
        { coalesce: "typing" },
        { activity: false },
      ]),
    };
  }

  private call(operation: OperationId): { do: "execute"; operation: OperationId; input: unknown } {
    const op = operations[operation] as AnyOperation;
    let input: Json = {};
    // A few that the schema refuses are left in: refusals must agree too.
    for (let tries = 0; tries < 6; tries++) {
      input = JSON.parse(JSON.stringify(this.input(operation))) as Json;
      if (op.input.safeParse(input).success) break;
    }
    return { do: "execute", operation, input };
  }

  private id(): string {
    // Neither rising nor falling, so that the order of ids is not the order things were made in.
    return mintedId((++this.made * 7919) % 10_007, "d000");
  }

  private ids(table: keyof State, keep: (row: Row) => boolean = () => true): string[] {
    return this.world[table]!.filter(keep).map((row) => row.id as string);
  }

  // One of `ids`, seldom one from anywhere else, and any id where there is none.
  private one(ids: readonly string[], others: keyof State = "documents"): string {
    const any = this.ids(others);
    // Often the one before: much of what goes wrong takes several changes to one page.
    if (this.last && ids.includes(this.last) && this.random.chance(0.35)) return this.last;
    if (ids.length && !this.random.chance(0.06)) return (this.last = this.random.pick(ids));
    return any.length ? this.random.pick(any) : mintedId(1, "eeee");
  }

  private live = (table: keyof State) => this.ids(table, (row) => row.deletedAt === undefined);
  private trashed = (table: keyof State) => this.ids(table, (row) => row.deletedAt !== undefined);

  private database(): string {
    const { databases, documents } = this.world;
    const shown = new Set(documents.filter((d) => !d.deletedAt).map((d) => d.id));
    return this.one(
      databases.filter((d) => !d.deletedAt && shown.has(d.id)).map((d) => d.id as string),
      "databases",
    );
  }

  private of(table: "properties" | "views", databaseId: string): Row[] {
    return this.world[table].filter((row) => row.databaseId === databaseId && !row.deletedAt);
  }

  private rows(databaseId: string, live = true): string[] {
    return this.ids("documents", (d) => d.parentId === databaseId && (!live || !d.deletedAt));
  }

  private title = () => {
    const { random } = this;
    const held = this.world.documents;
    return random.chance(0.4) && held.length
      ? (random.pick(held).title as string)
      : random.pick(TITLES);
  };

  private markdown(): string {
    const { random } = this;
    const written = this.world.documents;
    return random.chance(0.3) && written.length
      ? `See [[${String(random.pick(written).title)}]] and [[${String(random.pick(written).id)}]].\n`
      : random.pick(MARKDOWN);
  }

  private placed(siblings: readonly string[]): Json {
    const { random } = this;
    return random.weighted<() => Json>([
      [6, () => ({})],
      [2, () => ({ afterId: this.one(siblings) })],
      [2, () => ({ beforeId: this.one(siblings) })],
      [1, () => ({ afterId: this.one(siblings), beforeId: this.one(siblings) })],
      [2, () => ({ sortKey: random.pick(["a0", "a1", "b00"]) })],
    ])();
  }

  private maybe(probability: number, make: () => Json): Json {
    return this.random.chance(probability) ? make() : {};
  }

  // A value for a property: mostly one its type takes.
  private value(property: Row): unknown {
    const { random } = this;
    const config = property.config as {
      options?: { name: string }[];
      relation?: { databaseId: string };
    };
    if (random.chance(0.07)) return random.pick([null, 7, "text", true, ["a"], ""]);
    switch (property.type) {
      case "number":
        return random.pick([0, 1, -2, 3.5, 1e21]);
      case "uniqueId":
        return random.pick([5, "TSK-9", 12]);
      case "checkbox":
        return random.chance(0.5);
      case "date":
        return random.pick(DAYS);
      case "select":
      case "status":
        return random.pick([...OPTIONS, ...(config.options ?? []).map((o) => o.name)]);
      case "multiSelect":
        return random.some([...OPTIONS, ...(config.options ?? []).map((o) => o.name)], 3);
      case "relation": {
        const targets = this.rows(config.relation?.databaseId ?? "", random.chance(0.8));
        return targets.length ? random.some(targets, 3) : [];
      }
      case "person":
        return ["u1"];
      case "files":
        return ["map.png"];
      case "url":
        return "https://example.com";
      default:
        return random.pick(WORDS);
    }
  }

  private values(databaseId: string, by: "id" | "name" | "key" = "id"): Json {
    const stored = this.of("properties", databaseId).filter(
      (p) => !COMPUTED.has(p.type as string) || this.random.chance(0.03),
    );
    return Object.fromEntries(
      this.random.some(stored, 3).map((p) => [p[by] as string, this.value(p)]),
    );
  }

  private filter(databaseId: string): Json | null {
    const { random } = this;
    const properties = this.of("properties", databaseId);
    if (!properties.length || random.chance(0.15)) return null;
    const condition = (): Json => {
      const p = random.pick(properties);
      const ops = ["eq", "neq", "contains", "gt", "lte", "isEmpty", "isNotEmpty", "in"];
      const op = random.pick(ops);
      const held = this.world.documents.flatMap((d) =>
        d.parentId === databaseId ? [(d.properties as Json)[p.key as string] ?? []].flat() : [],
      );
      const value =
        p.type === "date" && random.chance(0.2)
          ? { relative: "today", amount: random.pick([0, 27, -5]), unit: "day" }
          : held.length && random.chance(0.6)
            ? random.pick(held)
            : (this.value(p) ?? "x");
      return {
        type: "condition",
        propertyId: random.pick([p.id, p.name]),
        op,
        ...(op.startsWith("is") ? {} : { value: op === "in" ? [value].flat() : value }),
      };
    };
    return random.chance(0.7)
      ? condition()
      : {
          type: "group",
          combinator: random.pick(["and", "or", "not"]),
          children: [condition(), condition()],
        };
  }

  private viewConfig(databaseId: string): Json {
    const { random } = this;
    const properties = this.of("properties", databaseId);
    if (!properties.length) return {};
    const ref = () => random.pick(properties).id;
    return {
      ...this.maybe(0.4, () => ({ filter: this.filter(databaseId) })),
      ...this.maybe(0.4, () => ({
        sorts: [{ propertyId: ref(), direction: random.pick(["asc", "desc"]) }],
      })),
      ...this.maybe(0.4, () => ({
        groupBy: random.chance(0.2)
          ? null
          : { propertyId: ref(), ...this.maybe(0.3, () => ({ hideEmpty: true })) },
      })),
      ...this.maybe(0.2, () => ({ columns: [{ propertyId: ref(), visible: false }] })),
      ...this.maybe(0.2, () => ({ limit: random.pick([1, 2, null]) })),
      ...this.maybe(0.2, () => ({
        summaries: { [ref() as string]: random.pick(["Sum", "Filled"]) },
      })),
    };
  }

  private propertyConfig(type: string, databaseId: string, optionIds = true): Json {
    const { random } = this;
    switch (type) {
      case "select":
      case "multiSelect":
      case "status":
        return this.maybe(0.7, () => ({
          options: random.some(OPTIONS, 3).map((name) => ({
            ...(optionIds ? { id: this.id() } : {}),
            name,
            color: random.pick(["red", "default"]),
          })),
        }));
      case "number":
        return this.maybe(0.5, () => ({ numberFormat: "integer" }));
      case "uniqueId":
        return this.maybe(0.5, () => ({ prefix: random.pick(["TSK", "AB", ""]) }));
      case "formula":
        return { expression: random.pick(EXPRESSIONS) };
      case "relation":
        return {
          relation: {
            databaseId: random.chance(0.3) ? databaseId : this.database(),
            twoWay: random.chance(0.5),
            ...this.maybe(0.3, () => ({ limit: "one" })),
          },
        };
      case "rollup": {
        const relations = this.of("properties", databaseId).filter((p) => p.type === "relation");
        if (!relations.length) return {};
        const relation = random.pick(relations);
        const target = (relation.config as { relation?: { databaseId: string } }).relation;
        const targets = this.of("properties", target?.databaseId ?? "");
        return {
          rollup: {
            relationPropertyId: relation.id,
            targetPropertyId: targets.length ? random.pick(targets).id : relation.id,
            function: random.pick(["count", "sum", "showOriginal", "percentEmpty", "latest"]),
          },
        };
      }
      case "button":
        return { button: { actions: [this.automationAction(databaseId)] } };
      default:
        return {};
    }
  }

  private automationAction(databaseId: string): Json {
    const { random } = this;
    if (random.chance(0.3))
      return { type: "addPage", databaseId: this.database(), title: "From {Name}" };
    const values = this.values(databaseId);
    for (const p of this.of("properties", databaseId)) {
      if (p.type === "number" && random.chance(0.4)) values[p.id as string] = { add: 1 };
      if (p.type === "date" && random.chance(0.4)) values[p.id as string] = { today: true };
    }
    return { type: "setValues", values };
  }

  private definition(databaseId: string): Json {
    const { random } = this;
    const strip = (row: Row, fields: string[]) =>
      Object.fromEntries(fields.map((field) => [field, row[field]]));
    const properties: Json[] = this.of("properties", databaseId)
      .filter((p) => p.type === "title" || random.chance(0.85))
      .map((p) => strip(p, ["id", "name", "type", "key", "config"]));
    if (random.chance(0.4)) properties.reverse();
    if (random.chance(0.4))
      properties.push({ id: this.id(), name: "Added", type: "text", key: random.pick(KEYS) });
    if (random.chance(0.3) && properties.length) random.pick(properties).name = random.pick(NAMES);
    const views = this.of("views", databaseId).map((v) =>
      strip(v, ["id", "name", "type", "config"]),
    );
    if (random.chance(0.3) || !views.length)
      views.push({ id: this.id(), name: "More", type: "list", config: {} });
    const database = this.world.databases.find((d) => d.id === databaseId);
    return { config: database?.config ?? {}, properties, views };
  }

  private input(operation: OperationId): Json {
    const { random } = this;
    const id = () => this.maybe(0.95, () => ({ id: this.id() }));
    const workspaceId = random.chance(0.95) ? WS : OTHER_WS;
    const childrenOf = (parentId: string | null) =>
      this.ids(
        "documents",
        (d) => (d.parentId ?? null) === parentId && !d.deletedAt && d.workspaceId === workspaceId,
      );
    const db = this.database();
    const property = () => {
      const live = this.of("properties", db);
      return live.length ? random.pick(live) : undefined;
    };
    const propertyId = () => (property()?.id as string) ?? this.one([], "properties");
    const propertyIds = () => this.of("properties", db).map((p) => p.id as string);
    const viewIds = () => this.of("views", db).map((v) => v.id as string);

    switch (operation) {
      case "doc.create": {
        const parentId = random.chance(0.35) ? null : this.one(this.live("documents"));
        return {
          workspaceId,
          ...id(),
          parentId,
          title: this.title(),
          ...this.maybe(0.4, () => ({ markdown: this.markdown() })),
          ...this.maybe(0.3, () => ({ properties: this.properties() })),
          ...this.placed(childrenOf(parentId)),
        };
      }
      case "doc.move": {
        const parentId = random.chance(0.4) ? null : this.one(this.live("documents"));
        return {
          id: this.one(this.live("documents")),
          parentId,
          ...this.placed(childrenOf(parentId)),
        };
      }
      // `links` and `backUnder` are for undo to write.
      case "doc.delete":
        return { id: this.one(this.live("documents")) };
      case "doc.rename":
        return { id: this.one(this.live("documents")), title: this.title() };
      case "doc.updateBody":
      case "doc.update": {
        const target = this.one(this.live("documents"));
        const held = this.world.bodies.find((b) => b.id === target)?.markdown as string | undefined;
        const body = random.chance(0.6)
          ? { markdown: this.markdown() }
          : {
              edits: [
                random.chance(0.5) || !held
                  ? { type: random.pick(["append", "prepend"]), newStr: this.markdown() }
                  : { oldStr: held.slice(0, 1 + random.int(12)), newStr: random.pick(WORDS) },
              ],
            };
        if (operation === "doc.updateBody") return { id: target, ...body };
        return {
          id: target,
          ...this.maybe(0.5, () => ({ title: this.title() })),
          ...this.maybe(0.4, () => ({ properties: this.properties() })),
          ...this.maybe(0.5, () => body),
        };
      }
      case "doc.setProperties":
        return {
          id: this.one(this.live("documents")),
          set: this.properties(),
          ...this.maybe(0.3, () => ({ unset: random.some(KEYS, 2) })),
        };
      case "doc.restoreVersion":
      case "doc.getVersion": {
        const versions = this.world.versions;
        const version = versions.length ? random.pick(versions) : undefined;
        return { id: version?.documentId ?? this.one([]), versionId: version?.id ?? "none" };
      }
      case "attachment.create":
        return {
          workspaceId,
          ...id(),
          ...this.maybe(0.6, () => ({ documentId: this.one(this.live("documents")) })),
          filename: random.pick(["map.png", "a.pdf"]),
          contentType: "image/png",
          size: 3,
          sha256: random.pick(["a", "b"]).repeat(64),
        };
      case "thread.create":
        return {
          documentId: this.one(this.live("documents")),
          ...id(),
          body: random.pick(WORDS),
          kind: random.pick(["note", "comment"]),
          ...this.maybe(0.4, () => ({ quote: random.pick(["atlas", "plain", "Goals"]) })),
        };
      case "database.create":
        return {
          workspaceId,
          title: this.title(),
          titlePropertyId: this.id(),
          viewId: this.id(),
          viewType: random.pick(["table", "board", "list"]),
          ...(random.chance(0.4)
            ? { documentId: this.one(this.live("documents")) }
            : {
                ...id(),
                ...this.maybe(0.3, () => ({ parentId: this.one(this.live("documents")) })),
              }),
        };
      case "database.update":
        return {
          id: db,
          ...this.maybe(0.4, () => ({ filter: this.filter(db) })),
          ...this.maybe(0.3, () => ({ templateIds: random.some(this.rows(db), 2) })),
          ...this.maybe(0.5, () => ({
            automations: random.chance(0.2)
              ? null
              : [
                  {
                    id: this.id(),
                    name: "Rule",
                    trigger: random.chance(0.4)
                      ? { type: "pageAdded" }
                      : { type: "valueChanged", propertyId: propertyId() },
                    actions: [this.automationAction(db)],
                  },
                ],
          })),
        };
      case "database.setDefinition":
        return { id: db, definition: this.definition(db) };
      case "database.query":
        return {
          databaseId: db,
          today: "2027-01-05",
          ...this.maybe(0.6, () => ({ viewId: this.one(viewIds(), "views") })),
          ...this.maybe(0.5, () => ({ view: { config: this.viewConfig(db) } })),
        };
      case "database.addProperty": {
        const type = random.pick(TYPES);
        return {
          databaseId: db,
          id: this.id(),
          name: random.pick(NAMES),
          type,
          config: this.propertyConfig(type, db),
          ...this.maybe(0.15, () => ({ key: random.pick(KEYS) })),
          ...this.maybe(0.3, () => this.placed(propertyIds())),
        };
      }
      case "database.updateProperty": {
        const p = property();
        return {
          id: p?.id ?? propertyId(),
          ...this.maybe(0.5, () => ({ key: random.pick([...KEYS, "Fresh key"]) })),
          ...this.maybe(0.7, () => ({ config: this.propertyConfig(String(p?.type), db) })),
        };
      }
      case "database.changePropertyType": {
        const type = random.pick(TYPES);
        return {
          id: propertyId(),
          type,
          ...this.maybe(0.6, () => ({ config: this.propertyConfig(type, db) })),
          ...this.maybe(0.2, () => ({ convert: false })),
        };
      }
      case "database.moveProperty":
        return { id: propertyId(), ...this.placed(propertyIds()) };
      case "database.addOption":
      case "database.updateOption":
      case "database.moveOption":
      case "database.deleteOption": {
        const with_ = this.of("properties", db).filter(
          (p) => (p.config as { options?: unknown[] }).options?.length,
        );
        const p = with_.length ? random.pick(with_) : property();
        const options = (p?.config as { options?: { id: string }[] } | undefined)?.options ?? [];
        const optionId = options.length ? random.pick(options).id : this.id();
        const target = { propertyId: p?.id ?? propertyId() };
        if (operation === "database.addOption")
          return { ...target, option: { id: this.id(), name: random.pick(OPTIONS) } };
        if (operation === "database.deleteOption") return { ...target, optionId };
        if (operation === "database.moveOption")
          return { ...target, optionId, index: random.int(3) };
        return { ...target, optionId, name: random.pick(OPTIONS), color: "pink" };
      }
      case "database.createView":
        return {
          databaseId: db,
          id: this.id(),
          name: random.pick(NAMES),
          type: random.pick(["table", "board", "list", "calendar"]),
          config: this.viewConfig(db),
          ...this.placed(viewIds()),
        };
      case "database.duplicateView":
        return { id: this.one(viewIds(), "views"), newId: this.id() };
      case "database.moveView":
        return { id: this.one(viewIds(), "views"), ...this.placed(viewIds()) };
      case "database.updateView":
        return { id: this.one(viewIds(), "views"), config: this.viewConfig(db) };
      case "database.createRow":
        return {
          databaseId: db,
          id: this.id(),
          title: this.title(),
          values: this.values(db),
          ...this.maybe(0.3, () => ({ templateId: this.one(this.rows(db)) })),
          ...this.maybe(0.3, () => ({ viewId: this.one(viewIds(), "views") })),
          ...this.maybe(0.3, () => ({ afterId: this.one(this.rows(db)) })),
        };
      case "database.setValues":
        return {
          databaseId: db,
          ...(random.chance(0.6)
            ? { rowIds: random.some(this.rows(db), 3), set: this.values(db) }
            : {
                updates: random
                  .some(this.rows(db), 3)
                  .map((rowId) => ({ rowId, set: this.values(db) })),
              }),
          ...this.maybe(0.3, () => ({ unset: random.some(propertyIds(), 1) })),
        };
      case "database.pressButton": {
        const buttons = this.world.properties.filter((p) => p.type === "button" && !p.deletedAt);
        const button = buttons.length ? random.pick(buttons) : undefined;
        return {
          propertyId: button?.id ?? propertyId(),
          rowId: this.one(this.rows((button?.databaseId as string) ?? db)),
        };
      }
      case "database.moveRow":
        return {
          rowId: this.one(this.rows(db)),
          ...this.maybe(0.6, () => ({ beforeId: this.one(this.rows(db)) })),
          ...this.maybe(0.6, () => ({
            viewId: this.one(viewIds(), "views"),
            group: random.pick([...OPTIONS, null]),
          })),
        };
      case "database.duplicateRows": {
        const rowIds = random.some(this.rows(db), 2);
        return { databaseId: db, rowIds, ids: rowIds.map(() => this.id()) };
      }
      case "database.deleteRows":
      case "database.restoreRows":
        return {
          databaseId: db,
          rowIds: random.some(random.chance(0.1) ? this.ids("documents") : this.rows(db, false), 3),
        };
      case "database.writeRows":
        return {
          databaseId: db,
          rows: Array.from({ length: 1 + random.int(3) }, () => ({
            ...this.maybe(0.6, () => ({ id: this.one(this.rows(db)) })),
            ...this.maybe(0.6, () => ({ title: this.title() })),
            ...this.maybe(0.7, () => ({
              values: this.values(db, random.pick(["id", "name", "key"])),
            })),
            ...this.maybe(0.2, () => ({ markdown: this.markdown() })),
            ...this.maybe(0.1, () => ({ delete: true })),
          })),
        };
      case "database.changeSchema": {
        const type = random.pick(TYPES);
        return {
          databaseId: db,
          ...this.maybe(0.5, () => ({
            add: [{ name: random.pick(NAMES), type, config: this.propertyConfig(type, db, false) }],
          })),
          ...this.maybe(0.5, () => ({
            update: [
              {
                property: random.pick([propertyId(), String(property()?.name)]),
                ...this.maybe(0.5, () => ({ name: random.pick(NAMES) })),
                ...this.maybe(0.4, () => ({ type: random.pick(TYPES) })),
              },
            ],
          })),
          ...this.maybe(0.3, () => ({ remove: [propertyId()] })),
        };
      }
      case "database.changeViews":
        return {
          databaseId: db,
          ...this.maybe(0.6, () => ({
            add: [{ name: "Another", type: "list", config: this.viewConfig(db) }],
          })),
          ...this.maybe(0.4, () => ({
            update: [{ view: this.one(viewIds(), "views"), config: this.viewConfig(db) }],
          })),
          ...this.maybe(0.2, () => ({ remove: [this.one(viewIds(), "views")] })),
        };
      // Ranking is each store's own, so what a limit cuts off is too.
      case "doc.search":
        return { workspaceId, query: this.word("query"), limit: 50 };
      case "workspace.rename":
        return { workspaceId, name: random.pick(["Studio", "Other"]) };
      case "inbox.capture":
        return {
          workspaceId,
          markdown: this.markdown() || "x",
          ...this.maybe(0.5, () => ({ title: this.title(), type: "article" })),
          ...this.maybe(0.3, () => ({ inbox: this.title() })),
        };
      default:
        return this.from(schemaOf(operation), operation, "", schemaOf(operation)) as Json;
    }
  }

  private properties(): Json {
    const { random } = this;
    return Object.fromEntries(
      random
        .some(KEYS, 3)
        .map((key) => [
          key,
          random.pick([random.pick(WORDS), 3, true, null, random.some(WORDS, 2)]),
        ]),
    );
  }

  // A value for a schema: ids by what the field names, words by what it is called.
  private from(schema: Schema, operation: string, field: string, root: Schema): unknown {
    const { random } = this;
    if (schema.$ref) {
      const name = schema.$ref.split("/").at(-1)!;
      if (name === "Uuid") return this.named(operation, field);
      if (name === "WorkspaceId") return WS;
      return this.from(root.$defs![name]!, operation, field, root);
    }
    if (schema.const !== undefined) return schema.const;
    if (schema.enum) return random.pick(schema.enum);
    const either = schema.anyOf ?? schema.oneOf;
    if (either) return this.from(random.pick(either), operation, field, root);
    switch (schema.type) {
      case "object": {
        const out: Json = {};
        for (const [name, part] of Object.entries(schema.properties ?? {}))
          if (schema.required?.includes(name) || random.chance(0.35))
            out[name] = this.from(part, operation, name, root);
        return out;
      }
      case "array":
        return Array.from({ length: Math.max(schema.minItems ?? 0, random.int(3)) }, () =>
          this.from(schema.items ?? {}, operation, field, root),
        );
      case "integer":
      case "number":
        return Math.min(schema.maximum ?? 9, Math.max(schema.minimum ?? 0, random.int(6)));
      case "boolean":
        return random.chance(0.5);
      case "null":
        return null;
      default:
        return this.word(field);
    }
  }

  private named(operation: string, field: string): string {
    const [group, name = ""] = operation.split(".");
    if (field === "id") {
      const restoring = name.startsWith("restore") || name === "purge";
      const pool = (table: keyof State) =>
        this.one(
          restoring && this.random.chance(0.8) ? this.trashed(table) : this.live(table),
          table,
        );
      if (group === "attachment") return pool("attachments");
      if (group === "thread") return pool("threads");
      if (group === "favorite") return this.id();
      if (/View$/.test(name)) return pool("views");
      if (/Property$/.test(name)) return pool("properties");
      if (group === "database") return pool("databases");
      return pool("documents");
    }
    if (field === "databaseId") return this.database();
    if (field === "threadId") return this.one(this.live("threads"), "threads");
    if (field === "viewId") return this.one(this.live("views"), "views");
    return this.one(this.live("documents"));
  }

  private word(field: string): string {
    const { random } = this;
    switch (field) {
      case "title":
        return this.title();
      case "name":
        return random.pick(NAMES);
      case "key":
        return random.pick(KEYS);
      case "blockId":
        return random.pick(["one", "goals"]);
      case "sessionId":
        return random.pick(["s1", "s2"]);
      case "query":
        return random.pick(["atlas", "map", "ünï", "TSK-9", "nt", "roadmpa", "the map"]);
      case "actors":
        return random.pick(["u1", "u2"]);
      default:
        return random.pick(WORDS);
    }
  }
}
