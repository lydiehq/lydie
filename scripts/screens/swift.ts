import { camel, capital } from "./types.ts";
import type { Declared, Field, Type } from "./types.ts";

const RESERVED = new Set([
  ..."as associatedtype break case catch class continue default defer deinit do else enum extension".split(
    " ",
  ),
  ..."fallthrough false for func guard if import in init inout internal is let nil operator private".split(
    " ",
  ),
  ..."protocol public repeat return self static struct subscript super switch throw throws true try".split(
    " ",
  ),
  ..."typealias var where while".split(" "),
]);
const word = (text: string) => (RESERVED.has(text) ? `\`${text}\`` : text);

export function swiftType(type: Type): string {
  switch (type.is) {
    case "string":
      return "String";
    case "int":
      return "Int";
    case "double":
      return "Double";
    case "bool":
      return "Bool";
    case "json":
      return "JSONValue";
    case "list":
      return `[${swiftType(type.of)}]`;
    case "map":
      return `[String: ${swiftType(type.of)}]`;
    case "optional":
      return `${swiftType(type.of)}?`;
    case "named":
      return type.name;
  }
}

const hasId = (fields: Field[]) =>
  fields.some(({ name, type }) => name === "id" && type.is === "string");
const isEntry = ({ cases }: Extract<Declared, { is: "union" }>) =>
  cases.every(({ fields }) => hasId(fields));

const about = (field: Field) => (field.about ? [`/// ${field.about}`] : []);
const indent = (lines: string[]) => lines.map((line) => (line ? `    ${line}` : line));

function struct(name: string, fields: Field[], nested = false): string[] {
  const isKeyed = !nested && hasId(fields);
  const taken = fields.map(({ name: key, type }) => {
    const none = type.is === "optional" ? " = nil" : "";
    return `${word(key)}: ${swiftType(type)}${none}`;
  });
  return [
    `public struct ${name}: Codable, Equatable, Sendable${isKeyed ? ", Identifiable" : ""} {`,
    ...indent([
      ...fields.flatMap((field) => [
        ...about(field),
        `public var ${word(field.name)}: ${swiftType(field.type)}`,
      ]),
      "",
      `public init(${taken.join(", ")}) {`,
      ...indent(fields.map(({ name: key }) => `self.${key} = ${word(key)}`)),
      "}",
    ]),
    "}",
  ];
}

function declaration(declared: Declared): string[] {
  const { name } = declared;
  if (declared.is === "struct") return struct(name, declared.fields);
  if (declared.is === "enum")
    return [
      `public enum ${name}: String, Codable, Equatable, Sendable {`,
      ...indent([
        ...declared.values.map((value) =>
          camel(value) === value ? `case ${word(value)}` : `case ${camel(value)} = "${value}"`,
        ),
        "/// One this build does not know.",
        "case unknown",
        "",
        "public init(from decoder: Decoder) throws {",
        "    let value = try decoder.singleValueContainer().decode(String.self)",
        "    self = Self(rawValue: value) ?? .unknown",
        "}",
      ]),
      "}",
    ];
  const { tag, cases } = declared;
  const holds = cases.filter(({ fields }) => fields.length > 0);
  return [
    `public enum ${name}: Codable, Equatable, Sendable${isEntry(declared) ? ", Identifiable" : ""} {`,
    ...indent([
      ...cases.map(({ value, fields }) =>
        fields.length > 0 ? `case ${word(value)}(${capital(value)})` : `case ${word(value)}`,
      ),
      "/// One this build does not know.",
      "case unknown(String)",
      "",
      // An entry of a list goes by its id, whichever case it is.
      ...(isEntry(declared)
        ? [
            "public var id: String {",
            "    switch self {",
            ...cases.map(({ value }) => `    case .${value}(let held): held.id`),
            "    case .unknown(let value): value",
            "    }",
            "}",
            "",
          ]
        : []),
      ...holds.flatMap(({ value, fields }) => [...struct(capital(value), fields, true), ""]),
      `private enum Tag: String, CodingKey { case ${word(tag)} }`,
      "",
      "public init(from decoder: Decoder) throws {",
      ...indent([
        `let value = try decoder.container(keyedBy: Tag.self).decode(String.self, forKey: .${tag})`,
        "switch value {",
        ...cases.map(({ value, fields }) =>
          fields.length > 0
            ? `case "${value}": self = .${value}(try ${capital(value)}(from: decoder))`
            : `case "${value}": self = .${value}`,
        ),
        "default: self = .unknown(value)",
        "}",
      ]),
      "}",
      "",
      "public func encode(to encoder: Encoder) throws {",
      ...indent([
        "var container = encoder.container(keyedBy: Tag.self)",
        "switch self {",
        ...cases.flatMap(({ value, fields }) => [
          `case .${value}${fields.length > 0 ? "(let held)" : ""}:`,
          `    try container.encode("${value}", forKey: .${tag})`,
          ...(fields.length > 0 ? ["    try held.encode(to: encoder)"] : []),
        ]),
        `case .unknown(let value): try container.encode(value, forKey: .${tag})`,
        "}",
      ]),
      "}",
    ]),
    "}",
  ];
}

export const swift = (declared: readonly Declared[], header: string): string =>
  [
    `// ${header}`,
    "import Foundation",
    "",
    ...declared.flatMap((each) => [...declaration(each), ""]),
  ]
    .join("\n")
    .trimEnd() + "\n";
