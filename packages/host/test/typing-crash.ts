// The app, killed by the system while someone types on a page of this phone. Run as a process of its own by
// typing-kill.test.ts: bun typing-crash.ts <folder> <page's id> <ms from the last text the core had to the end>.
import { join } from "node:path";

import { schema } from "@lydie/markdown";
import { Session } from "@lydie/plume";
import { lydiePreset } from "@lydie/plume-lydie";
import { createLiveCache } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";

import { openLocalText } from "../src/editor/local-text.ts";
import type { LocalView } from "../src/editor/local-text.ts";
import { openLocalWorkspace } from "../src/local-workspace.ts";

const [dir, id, ms] = process.argv.slice(2) as [string, string, string];
const store = await openNodeStore({ path: join(dir, "workspace.sqlite") });
const { runtime, workspaceId } = await openLocalWorkspace(store);
await runtime.execute("doc.create", { id, workspaceId, title: "Page", markdown: "Hello\n" });

let engine: Session | null = null;
const view: LocalView = {
  async load(json) {
    engine = new Session({
      ...lydiePreset(schema, { mac: true }),
      schema,
      doc: JSON.parse(json),
      mac: true,
    });
    return { loaded: true, changes: null };
  },
  flush: async () => null,
  document: async () => null,
  close: async () => {},
};
const core = { store, runtime, live: createLiveCache(store), hosted: null };
const text = openLocalText(core as never, id, view, { onChange() {}, onError: console.error });
while (!text.state().shown) await Bun.sleep(2);

const type = (typed: string) => {
  const block = engine!.blocks[0]!;
  const at = { block: block.key, offset: block.text.length };
  engine!.dispatch({
    type: "edit",
    from: at,
    to: at,
    text: typed,
    applied: false,
    rev: engine!.snapshot().rev,
  });
  text.changed(JSON.stringify(engine!.changes()));
};
for (const word of [" there,", " how", " are", " you"]) {
  type(word);
  await Bun.sleep(20);
}
await Bun.sleep(Number(ms));
process.kill(process.pid, "SIGKILL");
