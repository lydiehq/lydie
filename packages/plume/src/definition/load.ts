// A definition as what a Session takes: the document's data bound to a schema and the registry.
import { chainCommands } from "prosemirror-commands";
import { Schema } from "prosemirror-model";
import type { Node as PMNode, SchemaSpec } from "prosemirror-model";
import type { Command } from "prosemirror-state";

import { blockSelection } from "../block-selection";
import { nullsAsDefaults } from "../commands/behaviours";
import type { SelectedBlocks } from "../commands/keys";
import type { BlockDefinition, Definitions } from "../define";
import { cellStyle, gridStyle } from "../grid";
import type { InputRule } from "../input-rules";
import { MARK_ROLES, Names, NODE_ROLES, setNames } from "../names";
import type { CommandFactory, Preset } from "../session";
import type { ContainerStyle, ViewNode } from "../types";
import { PlumeDefinitionError } from "./errors";
import type { Issue } from "./errors";
import { VERSION } from "./format";
import type {
  Block,
  Definition,
  Given,
  Matched,
  Rule,
  SchemaJSON,
  Spec,
  Step,
  Style,
  TextValue,
  View,
} from "./format";
import { ALWAYS, EVENTS, PASTE, RULES, STEPS, VIEWS } from "./registry";
import type { Context, EventEntry, Params, RuleEntry, StepEntry } from "./registry";
import { readGiven, readMatched, textOf, TEXTS } from "./values";
import type { Attributes } from "./values";

export type LoadOptions = {
  // A schema the app has already, instead of the document's. What the definition says of nodes and
  // marks it lacks is then left out rather than refused.
  schema?: Schema;
  // Whether keys are an Apple keyboard's (`Key.only`).
  mac?: boolean;
  // A host's own selection of whole blocks besides Plume's, which block commands act on and keep.
  blocks?: SelectedBlocks;
  // Told of each part of the definition that was run, by its path (`keys[3].do[0]`), and whether it
  // applied. For reporting what recordings cover.
  trace?: (path: string, applied: boolean) => void;
};

// A definition without its schema, for a schema that is already there.
export type Behaviour = Omit<Definition, "schema">;

export type Loaded = { schema: Schema; preset: Preset };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const has = (table: object, name: unknown): name is string =>
  typeof name === "string" && Object.prototype.hasOwnProperty.call(table, name);
const show = (value: unknown) => JSON.stringify(value) ?? "nothing";

// Thrown inside one step, rule or block that names what the schema lacks: a problem, or, on a
// schema the app gave, a reason to leave it out.
class Lacking extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(message);
  }
}

const refused = () => false;

// The names a definition gives its nodes, without the rest of it.
export function namesIn(definition: Pick<Definition, "roles" | "blocks" | "toggle">): Names {
  const folds: Names["folds"] & Record<string, unknown> = {};
  const html: Names["html"] & Record<string, unknown> = {};
  for (const [name, block] of Object.entries(definition.blocks)) {
    if (block.tier === "container" && block.fold) folds[name] = block.fold;
    if (block.html) html[name] = block.html;
  }
  return new Names(definition.roles, folds, definition.toggle ?? null, html);
}

class Loader {
  readonly issues: Issue[] = [];
  private readonly context: Context;

  constructor(
    private readonly schema: Schema,
    private readonly names: Names,
    private readonly options: LoadOptions,
  ) {
    const own = options.blocks;
    this.context = {
      schema,
      names,
      blocks: own
        ? {
            range: (state) => own.range(state) ?? blockSelection.range(state),
            select: (doc, from, to) => own.select(doc, from, to),
          }
        : blockSelection,
    };
  }

  issue(path: string, message: string) {
    this.issues.push({ path, message });
  }

  // `make`, or null when it names what the schema lacks.
  attempt<T>(make: () => T): T | null {
    try {
      return make();
    } catch (error) {
      if (!(error instanceof Lacking)) throw error;
      if (!this.options.schema) this.issue(error.path, error.message);
      return null;
    }
  }

  private node(name: unknown, path: string) {
    if (!has(this.schema.nodes, name))
      throw new Lacking(path, `the schema has no node ${show(name)}`);
    return this.schema.nodes[name]!;
  }

  private mark(name: unknown, path: string) {
    if (!has(this.schema.marks, name))
      throw new Lacking(path, `the schema has no mark ${show(name)}`);
    return this.schema.marks[name]!;
  }

  private attribute(node: string, name: unknown, path: string) {
    const attrs = this.schema.nodes[node]?.spec.attrs ?? {};
    if (!has(attrs, name)) throw new Lacking(path, `${node} has no attribute ${show(name)}`);
  }

  // A built-in's parameters: nodes and marks as their types, and for attributes and values what
  // `read` makes of them.
  private params(
    given: Record<string, unknown>,
    params: Params,
    path: string,
    head: readonly string[],
    read: (value: unknown, node: string | undefined) => unknown,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const known = new Set(head);
    const node = Object.keys(params).find((name) => params[name] === "node" && has(given, name));
    const nodeName = node === undefined ? undefined : (given[node] as string);
    for (const [key, kind] of Object.entries(params)) {
      const optional = key.endsWith("?");
      const name = optional ? key.slice(0, -1) : key;
      const at = `${path}.${name}`;
      known.add(name);
      const value = given[name];
      if (value === undefined) {
        if (!optional) this.issue(at, `${show(given[head[0]!])} needs it`);
        continue;
      }
      const wrong = (wanted: string) => this.issue(at, `${show(value)} is not ${wanted}`);
      if (typeof kind !== "string") {
        if (!kind.includes(value as string)) wrong(`one of ${kind.join(", ")}`);
        else out[name] = value;
        continue;
      }
      switch (kind) {
        case "node":
          out[name] = this.node(value, at);
          break;
        case "mark":
          out[name] = this.mark(value, at);
          break;
        case "attribute":
          if (typeof value !== "string") wrong("the name of an attribute");
          else if (nodeName !== undefined) this.attribute(nodeName, value, at);
          out[name] = value;
          break;
        case "boolean":
        case "integer":
        case "text": {
          const right =
            kind === "integer"
              ? Number.isInteger(value)
              : typeof value === (kind === "text" ? "string" : "boolean");
          if (!right)
            wrong(
              kind === "boolean" ? "true or false" : `a${kind === "text" ? " text" : "n integer"}`,
            );
          out[name] = value;
          break;
        }
        case "attributes":
          if (!isObject(value)) {
            wrong("an object of attributes");
            break;
          }
          for (const attribute of Object.keys(value)) {
            if (nodeName !== undefined) this.attribute(nodeName, attribute, `${at}.${attribute}`);
          }
          out[name] = read(value, nodeName);
          break;
        case "value":
          out[name] = read({ value }, nodeName);
      }
    }
    for (const name of Object.keys(given)) {
      if (!known.has(name))
        this.issue(`${path}.${name}`, `${show(given[head[0]!])} takes no such parameter`);
    }
    return out;
  }

  step(given: Step, path: string): CommandFactory | null {
    const { names, context } = this;
    if (!has(STEPS, given.do)) {
      this.issue(`${path}.do`, `there is no built-in command ${show(given.do)}`);
      return null;
    }
    const entry: StepEntry = STEPS[given.do as keyof typeof STEPS];
    type Reader = (args: unknown) => Attributes | null;
    // Read for each run: null when an argument it needs is missing.
    const readers: [name: string, read: Reader][] = [];
    const fixed = this.attempt(() =>
      this.params(given, entry.params, path, ["do"], (values, node) => {
        const each = Object.entries(values as Record<string, Given>);
        return (args: unknown) => {
          const out: Attributes = {};
          for (const [name, value] of each) {
            const read = readGiven(value, args, names, node);
            if (!read) return null;
            if (read.found !== undefined) out[name] = read.found;
          }
          return out;
        };
      }),
    );
    if (!fixed) return null;
    const unfilled = entry.needs?.find((role) => !names.type(this.schema, role));
    if (unfilled) {
      if (!this.options.schema) this.issue(path, `${given.do} needs the role ${show(unfilled)}`);
      return null;
    }
    const { trace } = this.options;
    for (const [key, kind] of Object.entries(entry.params)) {
      const name = key.replace(/\?$/, "");
      if ((kind === "attributes" || kind === "value") && fixed[name])
        readers.push([kind === "value" ? `=${name}` : name, fixed[name] as Reader]);
    }
    return (args) => {
      const params = { ...fixed };
      for (const [name, read] of readers) {
        const values = read(args);
        if (!values) return refused;
        if (name.startsWith("=")) params[name.slice(1)] = values.value;
        // ProseMirror tells no attributes from an empty set of them.
        else params[name] = Object.keys(values).length ? values : undefined;
      }
      const command = entry.make(context, params as never, args);
      if (!trace) return command;
      return (state, dispatch, view) => {
        const applied = command(state, dispatch, view);
        if (dispatch) trace(path, applied);
        return applied;
      };
    };
  }

  chain(given: readonly Step[], path: string): CommandFactory {
    const steps = given
      .map((each, index) => this.step(each, `${path}[${index}]`))
      .filter((each) => each !== null);
    if (steps.length === 1) return steps[0]!;
    return (args) => chainCommands(...steps.map((make) => make(args)));
  }

  rule(given: Rule, path: string): InputRule | null {
    if (!has(RULES, given.kind)) {
      this.issue(`${path}.kind`, `there is no built-in rule ${show(given.kind)}`);
      return null;
    }
    const entry: RuleEntry = RULES[given.kind as keyof typeof RULES];
    let match: RegExp;
    try {
      match = new RegExp(given.match);
    } catch (error) {
      this.issue(`${path}.match`, (error as Error).message);
      return null;
    }
    if (!given.match.endsWith("$")) this.issue(`${path}.match`, "a rule's pattern ends in $");
    const { names, context } = this;
    const params = this.attempt(() =>
      this.params(given, entry.params, path, ["kind", "name", "match"], (values, node) => {
        const each = Object.entries(values as Record<string, Matched>);
        return (found: RegExpExecArray) =>
          Object.fromEntries(
            each.map(([name, value]) => [name, readMatched(value, found, names, node)]),
          );
      }),
    );
    if (!params) return null;
    const made = { ...entry.make(match, params as never, context), name: given.name };
    const { trace } = this.options;
    if (!trace) return made;
    return {
      ...made,
      handler: (...found) => {
        const tr = made.handler(...found);
        trace(path, tr !== null);
        return tr;
      },
    };
  }

  private text(value: TextValue, node: string, path: string) {
    if (typeof value === "string" || "content" in value) return;
    if ("join" in value) {
      for (const [index, part] of value.join.entries())
        this.text(part, node, `${path}.join[${index}]`);
      return;
    }
    if ("builtin" in value) {
      if (!has(TEXTS, value.builtin))
        this.issue(`${path}.builtin`, `there is no built-in text ${show(value.builtin)}`);
      else if (TEXTS[value.builtin]!.attr) this.attribute(node, value.attr, `${path}.attr`);
    } else this.attribute(node, value.attr, `${path}.attr`);
    if (value.or !== undefined) this.text(value.or, node, `${path}.or`);
  }

  private view(view: View, name: string, path: string): (node: PMNode) => ViewNode {
    if ("builtin" in view) {
      if (!has(VIEWS, view.builtin)) {
        this.issue(`${path}.builtin`, `there is no built-in view ${show(view.builtin)}`);
        return () => ({ kind: "rule" });
      }
      return VIEWS[view.builtin]!;
    }
    switch (view.kind) {
      case "rule":
        return () => ({ kind: "rule" });
      case "icon":
        return () => ({ kind: "icon", name: view.name });
      case "text":
        this.text(view.text, name, `${path}.text`);
        return (node) => ({
          kind: "text",
          text: textOf(view.text, node),
          ...(view.style ? { style: view.style } : {}),
        });
      case "pill":
        this.text(view.text, name, `${path}.text`);
        return (node) => ({
          kind: "pill",
          text: textOf(view.text, node),
          ...(view.tone ? { tone: view.tone } : {}),
        });
      case "image": {
        this.text(view.src, name, `${path}.src`);
        if (view.alt !== undefined) this.text(view.alt, name, `${path}.alt`);
        return (node) => {
          const alt = view.alt === undefined ? "" : textOf(view.alt, node);
          return { kind: "image", src: textOf(view.src, node), ...(alt ? { alt } : {}) };
        };
      }
      case "component": {
        const fallback = this.view(view.fallback, name, `${path}.fallback`);
        return (node) => ({
          kind: "component",
          name: view.name,
          props: node.attrs,
          fallback: fallback(node),
        });
      }
    }
  }

  private style(style: Style, name: string, path: string) {
    const { indent, marker, bar, fill, title, column, table } = style;
    if (title !== undefined) this.text(title, name, `${path}.title`);
    if (column) this.attribute(name, column.width, `${path}.column.width`);
    if (typeof fill === "object") this.attribute(name, fill.attr, `${path}.fill.attr`);
    marker?.forEach((each, index) => {
      if (each.kind === "checkbox")
        this.attribute(name, each.checked, `${path}.marker[${index}].checked`);
      if (each.kind === "number" && each.in !== undefined && has(this.schema.nodes, each.in))
        this.attribute(each.in, each.from, `${path}.marker[${index}].from`);
    });
    type At = Parameters<NonNullable<Extract<BlockDefinition, { tier: "container" }>["style"]>>[1];
    return (node: PMNode, at: At): ContainerStyle => {
      if (table === "grid") return gridStyle(node);
      if (table === "row") return { row: at.index };
      if (table === "cell") return cellStyle(node, at);
      const out: ContainerStyle = {};
      if (indent !== undefined) out.indent = indent;
      const mark = marker?.find((each) => each.in === undefined || each.in === at.parent.type.name);
      if (mark?.kind === "bullet") out.marker = { kind: "bullet" };
      else if (mark?.kind === "checkbox")
        out.marker = { kind: "checkbox", checked: node.attrs[mark.checked] === true };
      else if (mark)
        out.marker = { kind: "number", value: Number(at.parent.attrs[mark.from] ?? 1) + at.index };
      if (bar) out.bar = true;
      if (fill !== undefined)
        out.fill = (
          typeof fill === "string"
            ? fill
            : has(fill.map, node.attrs[fill.attr])
              ? fill.map[node.attrs[fill.attr] as string]
              : fill.else
        ) as ContainerStyle["fill"];
      const text = title === undefined ? "" : textOf(title, node);
      if (text) out.title = text;
      if (column) {
        const width: unknown = node.attrs[column.width];
        out.column = { index: at.index, width: typeof width === "number" ? width : null };
      }
      return out;
    };
  }

  block(name: string, block: Block, path: string): BlockDefinition | null {
    const { names } = this;
    return this.attempt((): BlockDefinition => {
      this.node(name, path);
      const events: BlockDefinition["on"] = {};
      for (const [event, given] of Object.entries(block.on ?? {})) {
        const at = `${path}.on.${event}`;
        if (!has(EVENTS, given.do)) {
          this.issue(`${at}.do`, `there is no built-in event ${show(given.do)}`);
          continue;
        }
        const entry: EventEntry = EVENTS[given.do as keyof typeof EVENTS];
        const params = this.params(given, entry.params, at, ["do"], () => null);
        if (typeof params.attribute === "string")
          this.attribute(name, params.attribute, `${at}.attribute`);
        const handle = entry.make(names, params as never);
        const { trace } = this.options;
        events[event] = !trace
          ? handle
          : (context) => (state, dispatch) => {
              const applied = handle(context)(state, dispatch);
              trace(at, applied);
              return applied;
            };
      }
      if (block.html) this.html(block.html, name, `${path}.html`);
      const on = block.on ? { on: events } : {};
      switch (block.tier) {
        case "text": {
          const { placeholder } = block;
          if (placeholder === undefined) return { tier: "text", ...on };
          this.text(placeholder, name, `${path}.placeholder`);
          return { tier: "text", placeholder: (node) => textOf(placeholder, node), ...on };
        }
        case "atom": {
          this.text(block.label, name, `${path}.label`);
          return {
            tier: "atom",
            view: this.view(block.view, name, `${path}.view`),
            label: (node) => textOf(block.label, node),
            ...on,
          };
        }
        case "container": {
          const { fold } = block;
          if (fold) {
            this.attribute(name, fold.attribute, `${path}.fold.attribute`);
            if (fold.line) this.attribute(name, fold.line.attribute, `${path}.fold.line.attribute`);
          }
          return {
            tier: "container",
            ...(block.style ? { style: this.style(block.style, name, `${path}.style`) } : {}),
            ...(fold
              ? {
                  folded: (node: PMNode) => names.isClosed(node),
                  foldable: (node: PMNode) => names.isFoldable(node),
                  shownWhenFolded: (node: PMNode) => (names.isToggle(node) ? 1 : 0),
                }
              : {}),
            ...on,
          };
        }
      }
    });
  }

  private html(html: NonNullable<Block["html"]>, node: string, path: string) {
    html.attributes?.forEach(({ attribute }, index, all) => {
      this.attribute(node, attribute, `${path}.attributes[${index}].attribute`);
      if (all.findIndex((each) => each.attribute === attribute) < index)
        this.issue(`${path}.attributes[${index}].attribute`, `${attribute} is there twice`);
    });
    if (html.textAttribute !== undefined)
      this.attribute(node, html.textAttribute, `${path}.textAttribute`);
    if (html.text !== undefined) this.text(html.text, node, `${path}.text`);
    if (html.caption) this.text(html.caption.text, node, `${path}.caption.text`);
  }

  load(definition: Behaviour): Preset {
    const { schema, names, context, options } = this;
    const { roles, toggle, blocks, commands: chains, track, decorations } = definition;
    const strict = !options.schema;
    for (const [role, name] of Object.entries(roles)) {
      const node = (NODE_ROLES as readonly string[]).includes(role);
      if (!node && !(MARK_ROLES as readonly string[]).includes(role))
        this.issue(`roles.${role}`, "there is no such role");
      else if (strict && !has(node ? schema.nodes : schema.marks, name))
        this.issue(`roles.${role}`, `the schema has no ${node ? "node" : "mark"} ${show(name)}`);
    }
    if (toggle) {
      const block = blocks[toggle.node];
      if (block?.tier !== "container" || !block.fold)
        this.issue("toggle.node", `${show(toggle.node)} is no container with a fold`);
      this.attempt(() => {
        for (const name of Object.keys(toggle.attributes ?? {}))
          this.attribute(toggle.node, name, `toggle.attributes.${name}`);
      });
    }

    const made: Record<string, BlockDefinition> = {};
    for (const [name, block] of Object.entries(blocks)) {
      const loaded = this.block(name, block, `blocks.${name}`);
      if (loaded) made[name] = loaded;
    }

    const commands: Record<string, CommandFactory> = {};
    for (const [name, chain] of Object.entries(chains))
      commands[name] = this.chain(chain, `commands.${name}`);

    const keymap: Record<string, Command> = {};
    const bound = new Set<string>();
    definition.keys.forEach(({ key, only, do: chain }, index) => {
      const path = `keys[${index}]`;
      const command = this.chain(chain, `${path}.do`)(undefined);
      for (const board of only ? [only] : ["apple", "other"]) {
        if (bound.has(`${board} ${key}`)) this.issue(`${path}.key`, `${key} is bound already`);
        bound.add(`${board} ${key}`);
      }
      if (!only || (only === "apple") === (options.mac === true)) keymap[key] = command;
    });

    definition.rules.forEach(({ name }, index, all) => {
      if (all.findIndex((each) => each.name === name) < index)
        this.issue(`rules[${index}].name`, `there is a rule ${show(name)} already`);
    });
    const inputRules = definition.rules
      .map((given, index) => this.rule(given, `rules[${index}]`))
      .filter((each) => each !== null);
    track.forEach((name, index) => {
      if (!has(chains, name)) this.issue(`track[${index}]`, `there is no command ${show(name)}`);
    });

    const plugins = definition.always
      .map((name, index) => {
        if (has(ALWAYS, name)) {
          const plugin = ALWAYS[name]!(context);
          const append = plugin?.spec.appendTransaction;
          if (!options.trace || !plugin || !append) return plugin;
          plugin.spec.appendTransaction = function (...given) {
            const tr = append.apply(this, given);
            if (tr) options.trace!(`always[${index}]`, true);
            return tr;
          };
          return plugin;
        }
        this.issue(`always[${index}]`, `there is no built-in ${show(name)}`);
        return null;
      })
      .concat(nullsAsDefaults(this.schema))
      .filter((plugin) => plugin !== null);
    const { trace } = options;
    const pastes = definition.paste.flatMap((name, index) => {
      if (has(PASTE, name)) return [{ run: PASTE[name]!, path: `paste[${index}]` }];
      this.issue(`paste[${index}]`, `there is no built-in ${show(name)}`);
      return [];
    });

    let syntax: Definitions["syntax"];
    decorations.forEach(({ group, by, node, language }, index) => {
      const path = `decorations[${index}]`;
      const engine = group === "find" || group === "placeholder";
      if (engine !== (by === "engine"))
        this.issue(`${path}.by`, `${show(group)} is the ${engine ? "engine" : "host"}'s`);
      if (group !== "syntax" || node === undefined) return;
      this.attempt(() => {
        this.node(node, `${path}.node`);
        if (language !== undefined) this.attribute(node, language, `${path}.language`);
        syntax = { node, language };
      });
    });

    return {
      definitions: {
        blocks: made,
        lineBreak: roles.lineBreak ?? "",
        ...(syntax ? { syntax } : {}),
      },
      keymap,
      commands,
      track: [...track],
      inputRules,
      ...(plugins.length ? { plugins } : {}),
      ...(pastes.length
        ? {
            paste: (state, clip) => {
              for (const { run, path } of pastes) {
                const tr = run(state, clip, names);
                trace?.(path, tr !== null);
                if (tr) return tr;
              }
              return null;
            },
          }
        : {}),
    };
  }
}

// Throws a PlumeDefinitionError that names every problem. It trusts the document's shape, as the
// types have it; `parseDefinition` in `@lydie/plume/definition` checks that too, for a document
// from elsewhere.
export function loadDefinition(
  definition: Behaviour & Partial<Pick<Definition, "schema">>,
  options: LoadOptions = {},
): Loaded {
  if (definition.plume !== VERSION) {
    const message = `this engine reads version ${VERSION}, not ${show(definition.plume)}`;
    throw new PlumeDefinitionError([{ path: "plume", message }]);
  }
  let { schema } = options;
  if (!schema) {
    const twice = repeated(definition.schema);
    if (twice.length) throw new PlumeDefinitionError(twice);
    try {
      schema = schemaFrom(definition.schema!);
    } catch (error) {
      throw new PlumeDefinitionError([{ path: "schema", message: (error as Error).message }]);
    }
  }
  const names = namesIn(definition);
  const loader = new Loader(schema, names, options);
  const preset = loader.load(definition);
  if (loader.issues.length) throw new PlumeDefinitionError(loader.issues);
  setNames(schema, names);
  return { schema, preset };
}

// The definition as a document of its own for `schema`: without what the schema lacks.
export function fitDefinition(definition: Behaviour, schema: Schema): Definition {
  const { plume, name, roles, toggle, blocks, rules, commands, keys, track, decorations } =
    definition;
  const loader = new Loader(schema, namesIn(definition), { schema });
  const kept = <T>(all: Record<string, T>, keep: (each: T, name: string) => boolean) =>
    Object.fromEntries(Object.entries(all).filter(([key, each]) => keep(each, key)));
  const steps = (chain: Step[]) => chain.filter((each) => loader.step(each, "") !== null);
  const ran = Object.fromEntries(
    Object.entries(commands).map(([key, chain]) => [key, steps(chain)]),
  );
  const held = kept(ran, (chain) => chain.length > 0);
  const fitted: Definition = {
    plume,
    name,
    schema: schemaJSON(schema),
    roles: kept(roles, (each) => has(schema.nodes, each) || has(schema.marks, each)),
    ...(toggle && has(schema.nodes, toggle.node) ? { toggle } : {}),
    blocks: kept(blocks, (block, key) => loader.block(key, block, "") !== null),
    rules: rules.filter((each) => loader.rule(each, "") !== null),
    commands: held,
    keys: keys
      .map((each) => ({ ...each, do: steps(each.do) }))
      .filter((each) => each.do.length > 0),
    track: track.filter((each) => has(held, each)),
    always: definition.always,
    paste: definition.paste,
    decorations: decorations.filter(({ node }) => node === undefined || has(schema.nodes, node)),
  };
  if (loader.issues.length) throw new PlumeDefinitionError(loader.issues);
  return fitted;
}

// The schema as data: its specs without their functions (`toDOM`, `parseDOM`).
export function schemaJSON(schema: Schema): SchemaJSON {
  const nodes: Spec[] = [];
  const marks: Spec[] = [];
  schema.spec.nodes.forEach((name, spec) => void nodes.push({ name, ...spec }));
  schema.spec.marks.forEach((name, spec) => void marks.push({ name, ...spec }));
  const topNode = schema.topNodeType.name;
  return JSON.parse(JSON.stringify({ topNode, nodes, marks })) as SchemaJSON;
}

// Names are checked to be none that an object would move (`NAME`), so an object keeps the order.
const byName = (specs: readonly Spec[] = []) =>
  Object.fromEntries(specs.map(({ name, ...spec }) => [name, spec]));

export const schemaFrom = ({ topNode, nodes, marks }: SchemaJSON): Schema =>
  new Schema({ topNode, nodes: byName(nodes), marks: byName(marks) } as SchemaSpec);

function repeated(schema: SchemaJSON | undefined): Issue[] {
  const issues: Issue[] = [];
  const seen = new Set<string>();
  for (const part of ["nodes", "marks"] as const) {
    schema?.[part]?.forEach(({ name }, index) => {
      if (seen.has(name))
        issues.push({
          path: `schema.${part}[${index}].name`,
          message: `${show(name)} is there twice`,
        });
      seen.add(name);
    });
  }
  return issues;
}
