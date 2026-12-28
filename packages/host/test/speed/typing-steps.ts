// What one save of typed text spends its time on, step by step, without compiled JavaScript:
//
//   BUN_JSC_useJIT=0 bun test/speed/typing-steps.ts [paragraphs…]
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse, schema } from "@lydie/markdown";
import { createHost } from "@lydie/plume";
import { lydiePreset } from "@lydie/plume-lydie";
import { bodyVersion, extract } from "@lydie/runtime";
import { createLiveCache, queries } from "@lydie/store";
import { plainText } from "@lydie/sync/pages";
import * as Y from "yjs";

import { bodyInverse } from "../../../runtime/src/handlers/doc.ts";
import { openInProcessStore } from "../../../store/test/native.ts";
import type { Statement } from "../../../store/test/native.ts";
import { createPlumeSession } from "../../src/editor/plume-session.ts";
import { openLocalWorkspace } from "../../src/local-workspace.ts";
import { bunClock, isInterpreted } from "./machine.ts";
import { median } from "./measure.ts";
import { openSharedPage, textOf } from "./typing.ts";
import { KEEP_ALL } from "./workspace.ts";

const sizes = process.argv.slice(2).map(Number);
const interpreted = isInterpreted();
const clock = bunClock();
const SAVES = 5;

for (const size of sizes.length > 0 ? sizes : [20, 500, 5_000]) {
  const dir = mkdtempSync(join(tmpdir(), "lydie-typing-"));
  const spent = new Map<string, number[]>();
  let pace = clock.pace();
  const add = (name: string, ms: number) => spent.set(name, [...(spent.get(name) ?? []), ms]);
  const step = <T>(name: string, run: () => T): T => {
    const since = clock.start();
    const result = run();
    add(name, since() / pace);
    return result;
  };
  let statements: Statement[] = [];
  const store = await openInProcessStore(join(dir, "local.sqlite"), {
    mode: "local",
    ...KEEP_ALL,
    heard: (statement) => statements.push(statement),
  });
  const { runtime, workspaceId } = await openLocalWorkspace(store);
  const live = createLiveCache(store);
  const markdown = textOf(size);
  const { id } = await runtime.execute("doc.create", { workspaceId, title: "Page", markdown });
  const entry = live.get(queries.getDoc(id));
  entry.subscribe(() => {});
  while (!entry.getSnapshot().data[0]) await clock.turn();

  const session = createPlumeSession();
  const json = step("open: parse the page", () => {
    parse(markdown);
    return session.documentFor(id, markdown).json;
  });
  session.opened(id, markdown);
  const engine = createHost({ schema, preset: lydiePreset(schema, { mac: true }) });
  const opened = JSON.parse(engine.open(`{"mac":true,"doc":${json}}`)) as {
    id: number;
    rev: number;
    blocks: { key: string; text: string }[];
  };
  const block = opened.blocks[Math.floor(opened.blocks.length / 2)]!;
  let before = markdown;
  let { rev } = opened;
  let offset = block.text.length;

  // The first save makes what the next ones find. The parts of a write are taken from every other save: each
  // remembers the text, and the write after it would find it done.
  for (let save = 0; save <= SAVES * 2; save++) {
    if (save === 1) spent.clear();
    const inParts = save % 2 === 0;
    pace = clock.pace();
    for (const letter of " word") {
      const at = { block: block.key, offset: offset++ };
      const intent = { type: "edit", from: at, to: at, text: letter, applied: true, rev };
      const answer = step("editor: a letter", () =>
        engine.dispatch(opened.id, JSON.stringify(intent)),
      );
      ({ rev } = JSON.parse(answer) as { rev: number });
    }
    const changes = step("editor: what changed", () => engine.changes(opened.id));
    add("bytes across", changes.length);
    const saved = step("core: the changes into the Markdown", () => session.changes(id, changes));
    if (!saved || saved === "whole") throw new Error("Nothing was saved");
    const next = saved.markdown;
    if (inParts) {
      step("  of the write: the text's version", () => bodyVersion(next));
      step("  of the write: what an undo puts back, each of two times", () =>
        bodyInverse(id, before, next, ""),
      );
      step("  of the write: links and ids out of the text", () => extract(next));
    }
    before = next;
    statements = [];
    const since = clock.start();
    await runtime.execute("doc.updateBody", { id, markdown: next }, { history: false });
    if (!inParts) add("core: the write, all of it", since() / pace);
    const after = clock.start();
    for (let turn = 0; turn < 40; turn++) await clock.turn();
    add("core: live queries after it", after() / pace);
    for (const { sql, ms } of statements) {
      const name = /UPDATE document_bodies/.test(sql)
        ? "  SQL: the text, and its search index"
        : /document_versions/.test(sql)
          ? "  SQL: the version"
          : /body_markdown/.test(sql)
            ? "  SQL: the page read back"
            : "  SQL: the rest";
      const key = `${name}#${save}`;
      spent.set(key, [(spent.get(key)?.[0] ?? 0) + ms / pace]);
    }
  }
  live.close();
  await store.close();

  // A shared page's words are read for the search once it is left alone, and its updates are made one after
  // two hundred.
  const synced = await openInProcessStore(join(dir, "synced.sqlite"), {
    mode: "synced",
    ...KEEP_ALL,
  });
  const shared = await openSharedPage(synced, size);
  shared.type(" and so");
  await shared.save();
  const [page] = await synced.yjs.stored();
  const stored = await synced.yjs.load(page!);
  pace = clock.pace();
  step("shared, 4 s after the last letter: its words for the search", () => plainText(stored));
  const doc = new Y.Doc();
  for (const update of stored) Y.applyUpdate(doc, update);
  const state = step("shared, every 200 saves: all of it as one update", () =>
    Y.encodeStateAsUpdate(doc),
  );
  const kept = clock.start();
  await synced.yjs.replace(`${page!}-made-one`, state);
  add("shared, every 200 saves: storing that", kept() / pace);
  await shared.close();
  await synced.close();
  for (const [name, [ms]] of [...spent])
    if (name.includes("#")) {
      spent.delete(name);
      if (!name.endsWith("#0")) add(name.split("#")[0]!, ms!);
    }
  console.log(
    `\n${size} paragraphs, ${(markdown.length / 1024).toFixed(0)} KB, ${interpreted ? "interpreted" : "compiled"}, pace ${pace.toFixed(1)}`,
  );
  for (const [name, all] of spent) console.log(`${median(all).toFixed(2).padStart(10)}  ${name}`);
  rmSync(dir, { recursive: true, force: true });
}
process.exit();
