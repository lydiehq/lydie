// What only a running hosted core can say of a live folder. Run: `bun run test:live` (LYDIE_API_URL).
import { afterAll, beforeAll, expect, test } from "bun:test";

import { readContent } from "@lydie/bridge-fs";

import { api } from "../../scripts/live/core.ts";
import { newWorld } from "../../scripts/live/world.ts";
import type { World } from "../../scripts/live/world.ts";

let world: World;

beforeAll(async () => {
  world = await newWorld({ pages: 120 });
}, 120_000);
afterAll(() => world?.close());

async function until<T>(probe: () => T | Promise<T>, what: string): Promise<NonNullable<T>> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(25);
  }
}

const idle = () =>
  until(async () => {
    const states = await Promise.all(world.computers.map((c) => c.state()));
    return states.every((s) => s.idle && s.sync === "synced");
  }, "everything to settle");

const pageCalled = async (title: string) =>
  [...(await world.cloud()).values()].find((p) => p.title === title);

// The versions a file has while `act` runs and until all is settled.
async function versions(path: string, act: () => unknown): Promise<string[]> {
  const [a] = world.computers;
  const seen: string[] = [];
  const look = setInterval(() => {
    const text = a!.read(path);
    if (text !== null && text !== seen.at(-1)) seen.push(text);
  }, 2);
  await act();
  await idle();
  await idle();
  clearInterval(look);
  return seen;
}

test("a row made as a file gets its number from the server, and its file is written again once", async () => {
  const [a, b] = world.computers;
  const path = "Live tasks/By hand.md";
  await a!.setOnline(false);
  await world.agent.call("write_database_rows", {
    databaseId: world.tasks,
    rows: [{ title: "Meanwhile", values: {} }],
  });
  const text = `---\n${world.key.note}: mine\n---\nWritten by hand.\n`;
  const offline = await versions.call(null, path, async () => {
    a!.write(path, text);
    await a!.state();
    await a!.setOnline(true);
    await until(() => pageCalled("By hand"), "the row");
  });
  const numbers = offline.map((t) => readContent(t).properties.Number);
  const page = (await pageCalled("By hand"))!;
  const other = (await pageCalled("Meanwhile"))!;
  console.log("numbers the file had, in turn:", numbers, "the server's:", page.properties.Number);
  expect(page.properties.Number).toBeNumber();
  expect(page.properties.Number).not.toBe(other.properties.Number);
  expect(numbers.at(-1)).toBe(page.properties.Number as number);
  expect(offline.length).toBeLessThanOrEqual(4);
  await until(() => b!.read(path) === a!.read(path), "the other folder");
});

test("a file moved to where others could read it is put back, and its page stays where it was", async () => {
  const [a] = world.computers;
  const cloud = [...(await world.cloud()).values()];
  const [shared, note] = [
    cloud.find((p) => p.title === "Folder 1")!,
    cloud.find((p) => p.title === "Note 1")!,
  ];
  await api(world.ada.token, `/v1/documents/${shared.id}/invite`, {
    email: world.bob.email,
    level: "view",
  });
  await idle();
  const from = a!.paths().get(note.id)!;
  expect(a!.move(from, "Folder 1/Note 1.md")).toBe(true);
  await until(() => a!.read(from), "the file to be back");
  await idle();
  expect((await world.cloud()).get(note.id)!.parentId).toBe(note.parentId);
  // Into one with the same readers it goes.
  expect(a!.move(from, "Folder 2/Note 1.md")).toBe(true);
  const folder = cloud.find((p) => p.title === "Folder 2")!.id;
  await until(
    async () => (await world.cloud()).get(note.id)!.parentId === folder,
    "the page to be moved",
  );
});

test("an edit on its way as the page is taken away is kept on that computer, and nowhere else", async () => {
  const c = world.computers[2]!;
  const page = (await pageCalled("Note 3"))!;
  const path = c.paths().get(page.id)!;
  await c.setOnline(false);
  expect(c.edit(path, (text) => `${text}\nOn the train.\n`)).toBe(true);
  await until(async () => !(await c.state()).idle, "the edit to be queued");
  await api(world.ada.token, `/v1/documents/${page.id}/restricted`, { restricted: true });
  await c.setOnline(true);
  await idle();
  await until(() => c.read(path) === null, "the file to leave");
  // Beside the page in this computer's trash, which has the file as it was.
  const holding = [...c.files()].filter(([, text]) => text.includes("On the train."));
  expect(holding.map(([at]) => at).filter((at) => !at.startsWith(".trash/"))).toEqual([
    c.copies[0]!.path,
  ]);
  expect([...(await world.cloud()).values()].some((p) => p.markdown.includes("train"))).toBe(false);
});

test("a file with other bytes than the server would write is sent once", async () => {
  const [a] = world.computers;
  const path = a!.paths().get((await pageCalled("Note 2"))!.id)!;
  const sent = async () =>
    (
      await api<{ versions: unknown[] }>(
        world.ada.token,
        `/v1/documents/${(await pageCalled("Note 2"))!.id}/versions`,
      )
    ).versions.length;
  const before = await sent();
  const seen = await versions(path, async () => {
    const mine = "\n*   a list by hand\n*   of   two\n\n\n\n__bold__ and no line end";
    a!.edit(path, (text) => text + mine);
    await until(
      async () => (await pageCalled("Note 2"))!.markdown.includes("by hand"),
      "the text to be sent",
    );
  });
  const page = (await pageCalled("Note 2"))!;
  console.log(
    "the file had",
    seen.length,
    "versions; the server keeps",
    JSON.stringify(page.markdown.slice(-70)),
  );
  expect(readContent(a!.read(path)!).body).toBe(page.markdown);
  expect(seen.length).toBeLessThanOrEqual(3);
  expect((await sent()) - before).toBeLessThanOrEqual(2);
});
