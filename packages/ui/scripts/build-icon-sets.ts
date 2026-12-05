// Writes src/icon-sets/mingcute/: MingCute's filled icons (Apache-2.0, src/icons/MINGCUTE-LICENSE)
// as `names.json` (the picker's categories, in order) and `shard-NNN.json` (the drawings, SHARD_SIZE
// icons each, in the same order), plus `index.ts`, which loads one shard at a time. Run
// `bun run generate:icons` in this package to refresh them; the files are committed, so the app
// needs no icon dependency.
const VERSION = "3.1.0";
const STYLE = "core-filled";
// Two rows of the picker: what is on screen at once spans a few shards, and an icon in the tree
// costs one small one.
const SHARD_SIZE = 16;

// MingCute's categories in the order the picker shows them (things a page is about first, the
// interface's own glyphs last), with the names people see. A category missing here fails the run.
const CATEGORIES: [id: string, name: string][] = [
  ["files", "Files"],
  ["education", "Education"],
  ["business", "Business"],
  ["communication", "Communication"],
  ["users", "People"],
  ["food", "Food"],
  ["nature", "Nature"],
  ["weather", "Weather"],
  ["sports", "Sports"],
  ["transportation", "Transport"],
  ["buildings", "Buildings"],
  ["locations", "Places"],
  ["media", "Media"],
  ["devices", "Devices"],
  ["design", "Design"],
  ["development", "Development"],
  ["editing", "Editing"],
  ["body", "Body"],
  ["emoji", "Faces"],
  ["shapes", "Shapes"],
  ["zodiac", "Zodiac"],
  ["cryptocurrency", "Cryptocurrency"],
  ["miscellaneous", "Other"],
  ["system", "System"],
  ["arrow", "Arrows"],
  ["brands", "Brands"],
];

type Element = { tag: string; attributes: Record<string, string> };
type Definition = {
  viewBox: string;
  elements: Element[];
  gradients?: unknown[];
  masks?: unknown[];
  clipPaths?: unknown[];
  patterns?: unknown[];
  groupMask?: unknown;
  metadata?: { category?: string };
};

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

// The icon's paths as markup inside an <svg fill="currentColor">, or null when it cannot take a
// colour (a gradient, a fixed fill) or is not on the 24 grid.
function body(definition: Definition): string | null {
  if (definition.viewBox !== "0 0 24 24") return null;
  if (
    definition.gradients?.length ||
    definition.masks?.length ||
    definition.clipPaths?.length ||
    definition.patterns?.length ||
    definition.groupMask
  )
    return null;
  let out = "";
  for (const { tag, attributes } of definition.elements) {
    if (tag !== "path" || attributes.fill !== "currentColor") return null;
    const rest = Object.entries(attributes).filter(([key]) => key !== "fill");
    out += `<path${rest.map(([key, value]) => ` ${key}="${escape(value)}"`).join("")}/>`;
  }
  return out || null;
}

const response = await fetch(`https://registry.npmjs.org/@mingcute/icons/-/icons-${VERSION}.tgz`);
if (!response.ok) throw new Error(`@mingcute/icons: ${response.status}`);
const archive = new Bun.Archive(await response.bytes());
const files = await archive.files(`package/dist/styles/${STYLE}/*.js`);

const byCategory = new Map<string, { name: string; body: string }[]>();
let skipped = 0;
for (const [path, file] of files) {
  // Each file is `const XIcon = {...};` and its exports: the object is JSON.
  const json = /^const \w+ = (\{.*\});$/m.exec(await file.text())?.[1];
  if (!json) throw new Error(`unexpected file: ${path}`);
  const definition = JSON.parse(json) as Definition;
  const drawn = body(definition);
  if (!drawn) {
    skipped++;
    continue;
  }
  const category = definition.metadata?.category ?? "miscellaneous";
  if (!CATEGORIES.some(([id]) => id === category)) throw new Error(`new category: ${category}`);
  const list = byCategory.get(category) ?? [];
  list.push({ name: path.slice(path.lastIndexOf("/") + 1, -".js".length), body: drawn });
  byCategory.set(category, list);
}

const names: [string, string[]][] = [];
const ordered: { name: string; body: string }[] = [];
for (const [id, title] of CATEGORIES) {
  const icons = (byCategory.get(id) ?? []).sort((a, b) =>
    a.name.localeCompare(b.name, "en", { numeric: true }),
  );
  names.push([title, icons.map((icon) => icon.name)]);
  ordered.push(...icons);
}

const out = new URL("../src/icon-sets/mingcute/", import.meta.url).pathname;
// Shards left from a larger set would otherwise linger.
for await (const old of new Bun.Glob("shard-*.json").scan(out))
  await Bun.file(`${out}${old}`).delete();
await Bun.write(`${out}names.json`, `${JSON.stringify(names)}\n`);
const shards: string[] = [];
for (let start = 0; start < ordered.length; start += SHARD_SIZE) {
  const file = `shard-${String(shards.length).padStart(3, "0")}.json`;
  const part = Object.fromEntries(
    ordered.slice(start, start + SHARD_SIZE).map((icon) => [icon.name, icon.body]),
  );
  await Bun.write(`${out}${file}`, `${JSON.stringify(part)}\n`);
  shards.push(file);
}
await Bun.write(
  `${out}index.ts`,
  [
    `// Written by scripts/build-icon-sets.ts from @mingcute/icons ${VERSION} (${STYLE}). Do not edit.`,
    `import names from "./names.json";`,
    ``,
    `export const NAMES = names as [category: string, names: string[]][];`,
    `export const SHARD_SIZE = ${SHARD_SIZE};`,
    ``,
    `export const SHARDS: (() => Promise<{ default: Record<string, string> }>)[] = [`,
    ...shards.map((file) => `  () => import("./${file}"),`),
    `];`,
    ``,
  ].join("\n"),
);
// The committed form: `bun fmt` lays the JSON out one entry per line.
const fmt = Bun.spawnSync(["bun", "fmt", out], { stderr: "inherit" });
if (fmt.exitCode !== 0) throw new Error("bun fmt failed");
console.log(
  `${ordered.length} icons in ${shards.length} shards (${skipped} left out: not one colour)`,
);
