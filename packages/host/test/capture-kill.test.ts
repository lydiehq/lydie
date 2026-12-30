import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { queries } from "@lydie/store";

import { openPhoneWithQueue } from "./capture-phone.ts";
import { expectKilled } from "./killed.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const ITEM = "0198f000-0000-7000-8000-000000000001";
const PHOTO = "0198f000-0000-7000-8000-000000000002";

// As the share extension leaves it.
async function shareTo(dir: string) {
  const folder = join(dir, "capture/queue", ITEM);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, PHOTO), "the photo's bytes");
  const item = {
    version: 1,
    id: ITEM,
    createdAt: "2026-12-27T10:00:00Z",
    title: "Trip",
    note: "By the lake",
    files: [{ id: PHOTO, name: "lake.png", type: "image/png" }],
    destination: { kind: "local" },
  };
  await writeFile(join(folder, "item.json"), JSON.stringify(item));
}

test.each(["saved", "leaving"])(
  "an app killed with an item %s and still on the disk has its page once, with what was written since",
  async (moment) => {
    const dir = mkdtempSync(join(tmpdir(), "lydie-capture-kill-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    await shareTo(dir);
    const app = Bun.spawn(["bun", join(import.meta.dir, "capture-crash.ts"), dir, moment], {
      stderr: "inherit",
    });
    await app.exited;
    expectKilled(app);
    expect(readdirSync(join(dir, "capture/queue"))).toHaveLength(1);

    const { store, runtime, workspaceId, queue } = await openPhoneWithQueue(dir);
    cleanups.push(() => store.close());
    const markdown = async () => (await store.getDoc(ITEM))?.body?.markdown;
    const saved = "By the lake\n\n![[lake.png]]\n";
    expect(await markdown()).toBe(saved);
    await runtime.execute("doc.updateBody", { id: ITEM, markdown: `${saved}\nWe went twice.\n` });

    await queue.drain();
    expect(await markdown()).toBe(`${saved}\nWe went twice.\n`);
    const titles = (await store.query(queries.children(workspaceId, null))).map(
      (page) => page.title,
    );
    expect(titles.filter((title) => title === "Trip")).toHaveLength(1);
    const attached = await store.query(queries.attachments(workspaceId, { documentId: ITEM }));
    expect(attached.map(({ filename }) => filename)).toEqual(["lake.png"]);
    expect(readdirSync(join(dir, "capture/queue"))).toEqual([]);
    expect(queue.getSnapshot()).toEqual({ busy: false, held: [] });
  },
);
