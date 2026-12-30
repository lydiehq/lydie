import { camel, capital } from "./types.ts";
import type { Declared, Field, Type } from "./types.ts";

const RESERVED = new Set(
  "as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while".split(
    " ",
  ),
);
const word = (text: string) => (RESERVED.has(text) ? `\`${text}\`` : text);

export function kotlinType(type: Type): string {
  switch (type.is) {
    case "string":
      return "String";
    case "int":
      return "Int";
    case "double":
      return "Double";
    case "bool":
      return "Boolean";
    case "json":
      return "JsonElement";
    // In full: a case of a union can be called List.
    case "list":
      return `kotlin.collections.List<${kotlinType(type.of)}>`;
    case "map":
      return `kotlin.collections.Map<String, ${kotlinType(type.of)}>`;
    case "optional":
      return `${kotlinType(type.of)}?`;
    case "named":
      return type.name;
  }
}

const indent = (lines: string[]) => lines.map((line) => (line ? `    ${line}` : line));

export function kotlin(
  declared: readonly Declared[],
  header: string,
  module: string,
  known: readonly Declared[] = declared,
): string {
  const enums = new Set(known.flatMap((each) => (each.is === "enum" ? [each.name] : [])));
  // With `coerceInputValues`, a value this build does not know becomes the default.
  const standard = ({ type }: Field) =>
    type.is === "optional"
      ? " = null"
      : type.is === "named" && enums.has(type.name)
        ? ` = ${type.name}.Unknown`
        : "";
  // A data class has to have a field.
  const data = (name: string, fields: Field[], parent = ""): string[] =>
    fields.length === 0
      ? [`data object ${name}${parent}`]
      : [
          `data class ${name}(`,
          ...indent(
            fields.flatMap((field) => [
              ...(field.about ? [`/** ${field.about} */`] : []),
              `val ${word(field.name)}: ${kotlinType(field.type)}${standard(field)},`,
            ]),
          ),
          `)${parent}`,
        ];
  const declaration = (each: Declared): string[] => {
    const { name } = each;
    if (each.is === "struct") return ["@Serializable", ...data(name, each.fields)];
    if (each.is === "enum")
      return [
        "@Serializable",
        `enum class ${name} {`,
        ...indent([
          ...each.values.map((value) => `@SerialName("${value}") ${capital(camel(value))},`),
          "/** One this build does not know. */",
          `@SerialName("unknown") Unknown,`,
        ]),
        "}",
      ];
    return [
      "@Serializable",
      `@JsonClassDiscriminator("${each.tag}")`,
      `sealed interface ${name} {`,
      ...indent([
        ...each.cases.flatMap(({ value, fields }) => [
          "@Serializable",
          `@SerialName("${value}")`,
          ...data(capital(value), fields, ` : ${name}`),
          "",
        ]),
        "/** One this build does not know. */",
        "@Serializable",
        `@SerialName("unknown")`,
        `data object Unknown : ${name}`,
      ]),
      "}",
    ];
  };
  const unions = declared.filter((each) => each.is === "union");
  return `${[
    `// ${header}`,
    "@file:OptIn(ExperimentalSerializationApi::class)",
    "",
    "package co.lydie.screens",
    "",
    "import kotlinx.serialization.ExperimentalSerializationApi",
    "import kotlinx.serialization.SerialName",
    "import kotlinx.serialization.Serializable",
    "import kotlinx.serialization.json.JsonClassDiscriminator",
    "import kotlinx.serialization.json.JsonElement",
    "import kotlinx.serialization.modules.SerializersModule",
    "",
    ...declared.flatMap((each) => [...declaration(each), ""]),
    `val ${module} = SerializersModule {`,
    ...indent(
      unions.map(
        ({ name }) =>
          `polymorphicDefaultDeserializer(${name}::class) { ${name}.Unknown.serializer() }`,
      ),
    ),
    "}",
  ].join("\n")}\n`;
}

// All of them, for `ScreenJson`: a union whose module it lacks throws at a case it does not know.
export const kotlinModules = (modules: readonly string[], header: string): string =>
  [
    `// ${header}`,
    "package co.lydie.screens",
    "",
    "import kotlinx.serialization.modules.plus",
    "",
    "val screenModules =",
    `    ${modules.join(" +\n        ")}`,
    "",
  ].join("\n");
