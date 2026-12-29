import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const FOLDERS = [
  "apps/ios/Sources",
  "apps/ios/Extensions",
  "packages/plume/native/ios/Sources/PlumeKit",
];
const NAME = /"([a-z0-9]+(?:\.[a-z0-9]+)*)"/g;

// The names of the system's symbols that the Swift asks for: after a word that takes one, and in the functions that
// answer with one. A name that a line has for something else is not always told apart, so it may be too many.
export function symbolsOf(swift: string): string[] {
  const found: string[] = [];
  let inside = false;
  for (const line of swift.split("\n")) {
    if (/(var symbol|func symbol)\b/.test(line)) inside = true;
    else if (/^ {0,4}\}/.test(line)) inside = false;
    const parts = inside
      ? [line.replace(/^\s*case .*?:(?= ")/, "")]
      : [...line.matchAll(/(?:systemName|systemImage|symbol|icon): ([^,)]*)/g)].map(
          ([, part]) => part!,
        );
    for (const part of parts) found.push(...[...part.matchAll(NAME)].map(([, name]) => name!));
  }
  return found;
}

export function symbolsIn(root: string): string[] {
  const names = FOLDERS.flatMap((folder) =>
    readdirSync(join(root, folder), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".swift"))
      .flatMap((file) => symbolsOf(readFileSync(join(root, folder, file), "utf8"))),
  );
  return [...new Set(names)].sort();
}
