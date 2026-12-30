// bun scripts/design/literals.ts: the colours, corner radii and text sizes that the iOS app's Swift writes out
// itself instead of taking them from the design. A list to work off, not a check: it never fails.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

export type Literal = { line: number; kind: "colour" | "radius" | "text size"; text: string };

const NUMBER = String.raw`\s*(?:0x[\da-fA-F_]+|[\d.]+)`;
const PATTERNS: [Literal["kind"], RegExp][] = [
  [
    "colour",
    /\b(?:UI)?Color\(\s*(?:red|displayP3Red|white|hue|hex|light|rgba|\.(?:sRGB|displayP3)\s*,\s*(?:red|white)):[^)]*\)?/g,
  ],
  // A bare system colour, which has no dark value of ours.
  [
    "colour",
    /\b(?:Color|UIColor)\.(?:system)?(?:red|orange|yellow|green|blue|purple|pink|brown|gr[ae]y|indigo|teal|cyan|mint)\b/gi,
  ],
  [
    "radius",
    new RegExp(String.raw`(?:\bcornerRadius:|\.cornerRadius\(|\.cornerRadius\s*=)${NUMBER}`, "g"),
  ],
  [
    "text size",
    new RegExp(
      String.raw`(?:\.system\(size:|[sS]ystemFont\(ofSize:|\bfixedSize:|\bUIFont\([^)]*size:)${NUMBER}`,
      "g",
    ),
  ],
];

export function literalsIn(swift: string): Literal[] {
  return swift.split("\n").flatMap((line, at) => {
    const code = line.replace(/(^|\s)\/\/.*$/, "");
    return PATTERNS.flatMap(([kind, pattern]) =>
      [...code.matchAll(pattern)].map(([text]) => ({ line: at + 1, kind, text: text.trim() })),
    );
  });
}

const IOS = join(import.meta.dir, "../../apps/ios");
// Made by this folder, and what turns a value into a colour.
const DESIGN = /\/Design\//;

export function swiftLiterals(): Map<string, Literal[]> {
  const found = new Map<string, Literal[]>();
  for (const folder of ["Sources", "Extensions"])
    for (const entry of readdirSync(join(IOS, folder), { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name);
      if (!entry.isFile() || !entry.name.endsWith(".swift") || DESIGN.test(path)) continue;
      const literals = literalsIn(readFileSync(path, "utf8"));
      if (literals.length > 0) found.set(relative(IOS, path), literals);
    }
  return new Map([...found].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1)));
}

if (import.meta.main) {
  const files = swiftLiterals();
  const all = [...files.values()].flat();
  const count = (kind: Literal["kind"]) => all.filter((each) => each.kind === kind).length;
  console.log(
    `${all.length} in ${files.size} files: ${count("colour")} colours, ${count("radius")} radii, ${count("text size")} text sizes`,
  );
  for (const [file, literals] of files) {
    console.log(`\n${literals.length}  ${file}`);
    for (const { line, kind, text } of literals) console.log(`    ${line}: ${kind}  ${text}`);
  }
}
