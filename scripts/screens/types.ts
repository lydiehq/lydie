// The types a JSON Schema describes, in the few shapes the screen contracts are written in. A schema
// that needs another shape is refused, so every language can say what a contract says.
export type Type =
  | { is: "string" | "int" | "double" | "bool" | "json" }
  | { is: "list"; of: Type }
  | { is: "map"; of: Type }
  | { is: "optional"; of: Type }
  | { is: "named"; name: string };

export type Field = { name: string; type: Type; about?: string };

export type Declared =
  | { is: "enum"; name: string; values: string[] }
  | { is: "struct"; name: string; fields: Field[] }
  | { is: "union"; name: string; tag: string; cases: { value: string; fields: Field[] }[] };

export type Schema = {
  $ref?: string;
  $defs?: Record<string, Schema>;
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  additionalProperties?: Schema | boolean;
  description?: string;
};

// Handed on as they are: a union without a tag, or a depth no type can say.
const OPAQUE = new Set(["FilterNode"]);

// "copy-link" as a name: copyLink.
export const camel = (text: string) =>
  text.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase());
export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const refName = (ref: string) => ref.replace("#/$defs/", "");
const fails = (at: string, why: string): never => {
  throw new Error(`${at}: ${why}`);
};

// Every type `roots` lead to. `rename`: what a definition is called in the languages.
export function declarations(
  roots: readonly Schema[],
  defs: Record<string, Schema>,
  rename: (id: string) => string,
): Declared[] {
  const declared = new Map<string, Declared>();

  function typeOf(schema: Schema, at: string, name: string): Type {
    if (schema.$ref) {
      const id = refName(schema.$ref);
      if (OPAQUE.has(id)) return { is: "json" };
      const target = defs[id] ?? fails(at, `there is no ${id}`);
      const plain = target.enum || target.oneOf || target.properties;
      if (!plain) return typeOf(target, id, name);
      declare(target, id, rename(id));
      return { is: "named", name: rename(id) };
    }
    if (Array.isArray(schema.type)) {
      const [type, ...rest] = schema.type.filter((each) => each !== "null");
      if (rest.length > 0 || rest.length === schema.type.length - 1)
        return fails(at, "a union of plain types");
      return { is: "optional", of: typeOf({ ...schema, type }, at, name) };
    }
    if (schema.anyOf) {
      const [one, ...rest] = schema.anyOf.filter((each) => each.type !== "null");
      if (!one || rest.length > 0 || schema.anyOf.length === 1)
        return fails(at, "a union without a tag");
      return { is: "optional", of: typeOf(one, at, name) };
    }
    if (schema.enum || schema.oneOf || schema.properties) {
      declare(schema, at, name);
      return { is: "named", name };
    }
    switch (schema.type) {
      case "string":
        return { is: "string" };
      case "integer":
        return { is: "int" };
      case "number":
        return { is: "double" };
      case "boolean":
        return { is: "bool" };
      case "array":
        return { is: "list", of: typeOf(schema.items ?? fails(at, "a list of what"), at, name) };
      case "object":
        return typeof schema.additionalProperties === "object"
          ? { is: "map", of: typeOf(schema.additionalProperties, at, name) }
          : fails(at, "an object without fields");
      case undefined:
        if (Object.keys(schema).every((key) => key === "description" || key === "default"))
          return { is: "json" };
    }
    return fails(at, "a schema without a type");
  }

  function fieldsOf(schema: Schema, at: string, name: string, tag?: string): Field[] {
    const required = new Set(schema.required);
    return Object.entries(schema.properties ?? {})
      .filter(([key]) => key !== tag)
      .map(([key, each]) => {
        const type = typeOf(each, `${at}.${key}`, name + capital(key));
        // Null and left out are one thing, so a field cannot say both.
        const optional = !required.has(key) && type.is !== "optional";
        return {
          name: key,
          type: optional ? { is: "optional", of: type } : type,
          ...(each.description ? { about: each.description } : {}),
        };
      });
  }

  function declare(schema: Schema, at: string, name: string) {
    if (declared.has(name)) return;
    if (schema.enum) {
      const values = schema.enum.map((value) =>
        typeof value === "string" && value !== "unknown" ? value : fails(at, `the value ${value}`),
      );
      declared.set(name, { is: "enum", name, values });
      return;
    }
    if (schema.oneOf) {
      const variants = schema.oneOf.map((each) =>
        each.$ref ? (defs[refName(each.$ref)] ?? fails(at, "a case that is not there")) : each,
      );
      const tag =
        ["kind", "type", "op"].find((key) =>
          variants.every((each) => typeof each.properties?.[key]?.const === "string"),
        ) ?? fails(at, "a union without a tag");
      const union: Declared = { is: "union", name, tag, cases: [] };
      declared.set(name, union);
      for (const each of variants) {
        const value = each.properties![tag]!.const as string;
        union.cases.push({
          value,
          fields: fieldsOf(each, `${at}.${value}`, name + capital(value), tag),
        });
      }
      return;
    }
    const struct: Declared = { is: "struct", name, fields: [] };
    declared.set(name, struct);
    struct.fields = fieldsOf(schema, at, name);
  }

  for (const root of roots) typeOf(root, "root", "Root");
  return [...declared.values()];
}
