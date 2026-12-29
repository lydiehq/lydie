// The Yjs binding, the collab host and the web editor's own binding (`@tiptap/y-tiptap`) as copies on
// the edited copies of ProseMirror and Plume, all on one copy of Yjs, with client ids and a clock of the
// case's own.
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { edited } from "./edits";
import type { YjsEdit } from "./yjs";
import { yjsSource } from "./yjs";

type SourceEdit = { file: string; find: string; replace: string; count?: number };

export type SharedEdits = {
  binding?: readonly SourceEdit[];
  yjs?: readonly YjsEdit[];
  plume?: readonly SourceEdit[];
  // As y-prosemirror has it: what does not fit the schema is deleted for everyone.
  unguarded?: boolean;
};

type CollabHost = typeof import("../../plume-yjs/src/collab-host");
type Host = ReturnType<CollabHost["createCollabHost"]>;

export type SharedModules = {
  createCollabHost(
    ...own: Parameters<CollabHost["createCollabHost"]>
  ): Host & { session(id: number): import("../../plume/src/index").Session };
  hashOfJSON(json: unknown): string;
  Y: typeof import("yjs");
  web: typeof import("@tiptap/y-tiptap");
  // Of the app's web editor: nothing is deleted to make a page fit.
  guard: typeof import("../../editor/src/extensions/shared-content");
};

const here = Bun.fileURLToPath(import.meta.url);
const installed = join(dirname(here), "../../plume-yjs");
// Beside the Plume the harness is told to take.
const { PLUME_SOURCE } = process.env;
const yjsPackage = PLUME_SOURCE ? join(PLUME_SOURCE, "../../plume-yjs") : installed;
const packageOf = (specifier: string, from: string) => {
  let dir = dirname(Bun.resolveSync(specifier, from));
  const name = specifier.startsWith("@") ? specifier : specifier.split("/")[0]!;
  while (!dir.endsWith(`node_modules/${name}`)) dir = dirname(dir);
  return dir;
};

const fails = (flag: string, what: string) =>
  `if ((globalThis as any).${flag} === "${what}") throw new Error("planted");\n`;

// What the reference does otherwise than its source: the case says the client id and the time.
const always: SourceEdit[] = [
  {
    file: "collab-host.ts",
    find: 'function replica({ state, updates, version, fragment = "default" }: YjsState) {',
    replace:
      'function replica({ state, updates, version, fragment = "default", client }: YjsState & { client: number }) {',
  },
  {
    file: "collab-host.ts",
    find: 'const doc = new Y.Doc({ guid: "replica" });',
    replace: 'const doc = new Y.Doc({ guid: "replica" });\n  doc.clientID = client;',
  },
  {
    file: "collab-host.ts",
    find: "const { host: plain, add } = createHostParts(own);",
    replace: "const { host: plain, add, get } = createHostParts(own);",
  },
  {
    file: "collab-host.ts",
    find: "  return host;\n",
    replace: "  return Object.assign(host, { session: get });\n",
  },
  // What a case has fail (`Failing` in intents.ts). Not the trial of whether a page fits, which in the native engine
  // has nothing that can.
  {
    file: "y-tiptap/lib/utils/conversion/createNodeFromYElement.ts",
    find: "  const cachedNode = meta.mapping.get(el);\n",
    replace: `if ("undoManager" in meta) ${fails("plumeFails", "reads")}  const cachedNode = meta.mapping.get(el);\n`,
  },
  {
    file: "binding.ts",
    find: "      session.transact(tr.setMeta(bindingKey, { remote: true })",
    replace: `${fails("plumeFails", "shows")}      session.transact(tr.setMeta(bindingKey, { remote: true })`,
  },
  {
    file: "binding.ts",
    find: "      if (this.undoDispatch) this.undoDispatch(tr);",
    replace: `${fails("plumeFails", "shows")}      if (this.undoDispatch) this.undoDispatch(tr);`,
  },
  { file: "awareness.ts", find: "Date.now()", replace: "globalThis.plumeNow()", count: 3 },
  { file: "binding.ts", find: "Date.now()", replace: "globalThis.plumeNow()", count: 2 },
];

const unguarded: SourceEdit[] = [
  { file: "collab-host.ts", find: "onFit(next) {", replace: "unused(next: Fit) {" },
  {
    file: "collab-host.ts",
    find: "const change = () => (changed = true);",
    replace: "const change = () => {};",
  },
];

const webReads = (text: string) => {
  const find = "\tconst cachedNode = meta.mapping.get(el);\n";
  const replace = `if (globalThis.plumeWebFails === "reads") throw new Error("planted");\n${find}`;
  return edited(text, { find, replace }, "y-tiptap");
};

export async function copyShared(dir: string, edits: SharedEdits): Promise<SharedModules> {
  const modules = join(dir, "node_modules");
  const asPackage = (name: string, target: string) => {
    const own = join(modules, name);
    mkdirSync(own, { recursive: true });
    const text = JSON.stringify({ name, type: "module", exports: "./index.js" });
    writeFileSync(join(own, "package.json"), text);
    writeFileSync(join(own, "index.js"), `export * from ${JSON.stringify(target)};`);
  };
  writeFileSync(join(dir, "yjs.mjs"), yjsSource(edits.yjs));
  asPackage("yjs", join(dir, "yjs.mjs"));
  asPackage("@lydie/plume", join(dir, "src/index.ts"));
  for (const name of ["lib0", "prosemirror-view"])
    symlinkSync(
      packageOf(name === "lib0" ? "lib0/encoding" : name, installed),
      join(modules, name),
    );
  const web = join(dir, "web.mjs");
  // Without its timers: they never came in the middle of a case, and those of every case so far were kept,
  // with their pages, until the run was over.
  const text = readFileSync(
    join(packageOf("@tiptap/y-tiptap", installed), "dist/index.js"),
    "utf8",
  );
  writeFileSync(
    web,
    `${webReads(text).replace(/\b(?:eventloop\.)?timeout\(0, /g, "later(")}\nfunction later() {}\n`,
  );

  const kept = join(yjsPackage, "../editor/src/extensions/shared-content.ts");
  const guard = readFileSync(kept, "utf8")
    .replaceAll("@tiptap/pm/", "prosemirror-")
    .replaceAll("@tiptap/y-tiptap", "./web.mjs");
  writeFileSync(join(dir, "shared-content.ts"), guard);
  const blocks = readFileSync(join(dirname(kept), "kept-blocks.ts"), "utf8");
  writeFileSync(join(dir, "kept-blocks.ts"), blocks.replaceAll("@tiptap/pm/", "prosemirror-"));

  const source = join(dir, "plume-yjs");
  cpSync(join(yjsPackage, "src"), source, {
    recursive: true,
    filter: (path) => !path.endsWith(".test.ts"),
  });
  const own = edits.unguarded ? unguarded : [];
  for (const edit of [...(edits.binding ?? []), ...always, ...own]) {
    const path = join(source, edit.file);
    writeFileSync(path, edited(readFileSync(path, "utf8"), edit, edit.file));
  }
  const load = async (path: string): Promise<unknown> => await import(join(dir, path));
  const host = (await load("plume-yjs/collab-host.ts")) as SharedModules;
  const hash = "plume-yjs/y-tiptap/lib/utils/conversion/hashOfJSON.ts";
  return {
    createCollabHost: host.createCollabHost,
    hashOfJSON: ((await load(hash)) as SharedModules).hashOfJSON,
    Y: (await load("yjs.mjs")) as SharedModules["Y"],
    web: (await import(web)) as SharedModules["web"],
    guard: (await load("shared-content.ts")) as SharedModules["guard"],
  };
}
