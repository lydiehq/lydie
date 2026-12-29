// `bun scripts/y-tiptap-tests.ts`: takes y-tiptap's own tests from its repository, for the version that is installed.
// The commit is the last before that release, and its source must be what the package has. Asks the network; installs
// nothing.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { ask, registryOf } from "./releases";

const NAME = "@tiptap/y-tiptap";
const DIR = "packages/y-tiptap";
const API = "https://api.github.com/repos/ueberdosis/tiptap";
const RAW = "https://raw.githubusercontent.com/ueberdosis/tiptap";
type Tree = { tree: { path: string; type: string }[] };

// Where the tests find what they import, from `tests/`.
const VENDORED = "../../../src/y-tiptap/lib";
const IMPORTS: [RegExp, string][] = [
  [/^vite-plus\/test$/, "../upstream"],
  [/\/createTestView\.js$/, "../upstream"],
  [/\/(?:createEmptyMeta|getSyncPluginState)\.js$/, "../upstream"],
  [/\/testSchema\.js$/, "../test-schema"],
  [/\/syncDocuments\.js$/, "../sync-documents"],
  [/^prosemirror-schema-basic$/, "../schema-basic"],
  [/\/yXmlFragmentToProsemirrorJSON\.js$/, "@tiptap/y-tiptap"],
  [/^@tiptap\/y-tiptap$/, "../upstream"],
];

export const rewritten = (text: string, folder: string) =>
  "// @ts-nocheck: upstream is not written for noUncheckedIndexedAccess.\n\n" +
  text.replace(/(from\s+)(["'])([^"']+)\2/g, (all, from: string, _quote, name: string) => {
    const known = IMPORTS.find(([pattern]) => pattern.test(name));
    if (known) return `${from}"${known[1]}"`;
    if (!name.startsWith(".")) return all;
    const path = join(folder, name).replace(/^src\/lib\//, "");
    return `${from}"${VENDORED}/${path.replace(/\.js$/, "")}"`;
  });

async function text(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response.text();
}

export async function commitOf(version: string): Promise<string> {
  const published = (await registryOf(NAME)).time[version];
  if (!published) throw new Error(`There is no ${NAME} ${version}`);
  const query = `path=${DIR}&until=${published}&per_page=1`;
  const [last] = (await ask<{ sha: string }[]>(`${API}/commits?${query}`)) ?? [];
  if (!last) throw new Error(`No commit of ${DIR} before ${published}`);
  return last.sha;
}

const filesAt = async (commit: string) => {
  const found = await ask<Tree>(`${API}/git/trees/${commit}?recursive=1`);
  if (!found) throw new Error(`GitHub did not answer about ${commit}`);
  return found.tree
    .filter(({ path, type }) => type === "blob" && path.startsWith(`${DIR}/`))
    .map(({ path }) => path.slice(DIR.length + 1));
};

// Puts the tests of a release in a checkout that has that release installed.
export async function refresh(root: string, version: string) {
  const suite = join(root, "packages/plume-yjs/test/y-tiptap");
  const to = join(suite, "tests");
  const installed = join(root, "node_modules", NAME);
  const { notCopied, NEWER } = (await import(join(suite, "not-applicable.ts"))) as {
    notCopied: { file: string }[];
    NEWER: Record<string, string>;
  };
  const commit = await commitOf(version);
  const files = await filesAt(commit);
  const at = (from: string, file: string) => text(`${RAW}/${from}/${DIR}/${file}`);
  for (const file of files.filter((path) => /^src\/.*(?<!\.test)\.ts$/.test(path)))
    if ((await at(commit, file)) !== readFileSync(join(installed, file), "utf8"))
      throw new Error(`${file} at ${commit} is not what ${NAME} ${version} has`);
  const taken = files.flatMap((path) => {
    const name = basename(path).replace(".test.ts", ".ts");
    const isLeft = notCopied.some(({ file }) => file === name);
    return path.endsWith(".test.ts") && !isLeft ? [{ name, path, from: commit }] : [];
  });
  // Until a release has them.
  for (const [name, from] of Object.entries(NEWER))
    if (!taken.some((file) => file.name === name))
      taken.push({ name, path: `tests/integration/${name.replace(".ts", ".test.ts")}`, from });
  const texts = await Promise.all(taken.map(({ from, path }) => at(from, path)));
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  taken.forEach(({ name, path }, index) =>
    writeFileSync(join(to, name), rewritten(texts[index]!, path.slice(0, path.lastIndexOf("/")))),
  );
  return { commit, taken };
}

if (import.meta.main) {
  const root = join(import.meta.dir, "../../..");
  const manifest = readFileSync(join(root, "node_modules", NAME, "package.json"), "utf8");
  const { version } = JSON.parse(manifest) as { version: string };
  const { commit, taken } = await refresh(root, version);
  Bun.spawnSync([process.execPath, "fmt", join(root, "packages/plume-yjs/test/y-tiptap/tests")]);
  console.log(`${taken.length} files of ${NAME} ${version}, ${commit}`);
  console.log("Say so in packages/plume-yjs/src/y-tiptap/README.md");
}
