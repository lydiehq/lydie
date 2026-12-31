import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { readContent } from "./content.ts";
import { crashBody } from "./crash-body.ts";
import { TEMP_MARKER } from "./paths.ts";
import { cleanup, fixtureVault, openTestVault, tempDir } from "./test-utils.ts";

afterEach(cleanup);

test("a crash between the temp write and the rename leaves the original intact", async () => {
  const folder = fixtureVault({ "Note.md": "original\n" });
  const result = spawnSync(
    process.execPath,
    [
      join(import.meta.dirname, "crash-writer.fixture.ts"),
      join(folder, "Note.md"),
      "replacement\n",
    ],
    { encoding: "utf8" },
  );
  // Windows has no signals: the process is terminated and exits with a failure status.
  if (process.platform === "win32") expect(result.status).not.toBe(0);
  else expect(result.signal).toBe("SIGKILL");
  expect(readFileSync(join(folder, "Note.md"), "utf8")).toBe("original\n");
  const leftovers = readdirSync(folder).filter((n) => n.includes(TEMP_MARKER));
  expect(leftovers).toHaveLength(1);
  expect(readFileSync(join(folder, leftovers[0]!), "utf8")).toBe("replacement\n");

  // The leftover is hidden (never indexed) and removed when the vault opens.
  const vault = await openTestVault(folder);
  const tree = await vault.store.listTree(vault.workspaceId);
  expect(tree.map((t) => t.title)).toEqual(["Note"]);
  expect((await vault.store.getDoc(tree[0]!.id))?.body?.markdown).toBe("original\n");
  expect(readdirSync(folder).filter((n) => n.includes(TEMP_MARKER))).toEqual([]);
});

for (const after of [1, 6, 15]) {
  test(`killed while it writes, after ${after} notes: those are whole, and the workspace opens`, async () => {
    const folder = fixtureVault({ "Before.md": "before\n" });
    const databasePath = join(tempDir("lydie-db-"), "workspace.sqlite");
    const writer = Bun.spawn(
      [process.execPath, join(import.meta.dirname, "crash-vault.fixture.ts"), folder, databasePath],
      { stdout: "pipe", stderr: "inherit" },
    );
    const decoder = new TextDecoder();
    let told = "";
    for await (const chunk of writer.stdout) {
      told += decoder.decode(chunk, { stream: true });
      // Its next note is on the way.
      if (told.split("\n").length > after) writer.kill("SIGKILL");
    }
    await writer.exited;
    const complete = told.split("\n").slice(0, -1).map(Number);
    expect(complete.length).toBeGreaterThanOrEqual(after);

    const vault = await openTestVault(folder, { databasePath });
    const check = await vault.store.db.getAll<{ integrity_check: string }>(
      "PRAGMA integrity_check",
    );
    expect(check).toEqual([{ integrity_check: "ok" }]);
    const files = readdirSync(folder).filter((n) => !n.startsWith(".lydie"));
    // No half of a file, under any name.
    const bodies = new Map(
      files.map((n) => [n, readContent(readFileSync(join(folder, n), "utf8")).body]),
    );
    for (const i of complete) expect(bodies.get(`Note ${i}.md`)).toBe(crashBody(i, "changed"));
    for (const [name, body] of bodies) {
      const i = Number(/^Note (\d+)\.md$/.exec(name)?.[1] ?? Number.NaN);
      const whole = Number.isNaN(i)
        ? ["before\n"]
        : [crashBody(i, "made"), crashBody(i, "changed")];
      expect({ name, isWhole: whole.includes(body) }).toEqual({ name, isWhole: true });
    }
    // The database says what the folder says.
    const tree = await vault.store.listTree(vault.workspaceId);
    expect(tree.map((d) => `${d.title}.md`).sort()).toEqual(files.sort());
    for (const d of tree) {
      const body = (await vault.store.getDoc(d.id))?.body?.markdown;
      expect({ title: d.title, isSame: body === bodies.get(`${d.title}.md`) }).toEqual({
        title: d.title,
        isSame: true,
      });
    }
  }, 60_000);
}
