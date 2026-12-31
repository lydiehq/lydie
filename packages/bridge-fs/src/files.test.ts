// The files port's contract, against each implementation: they must agree, since the bridge
// cannot tell them apart.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { fakeDirectoryHandle } from "./fake-handles.ts";
import type { VaultChange, VaultFiles } from "./files.ts";
import { readFileState, writeIfUnchanged } from "./files.ts";
import { handleVaultFiles } from "./handle-files.ts";
import { memoryVaultFiles } from "./memory-files.ts";
import { nodeVaultFiles } from "./node-files.ts";
import { cleanup, tempDir, waitFor } from "./test-utils.ts";

afterEach(cleanup);

const implementations: [string, () => VaultFiles][] = [
  [
    "node",
    () => {
      const root = join(tempDir(), "vault");
      mkdirSync(root);
      return nodeVaultFiles(root);
    },
  ],
  ["memory", () => memoryVaultFiles()],
  ["handles", () => handleVaultFiles(fakeDirectoryHandle())],
  // Browsers whose handles cannot move (copy, then delete).
  ["handles without move", () => handleVaultFiles(fakeDirectoryHandle({ move: false }))],
];

describe.each(implementations)("%s files", (_name, make) => {
  test("write, read, stat and list", async () => {
    const files = make();
    expect(await files.read("Note.md")).toBeNull();
    expect(await files.readText("Note.md")).toBeNull();
    expect(await files.stat("Note.md")).toBeNull();
    expect(await files.list("Missing")).toBeNull();

    const written = await files.write("Deep/Folder/Note.md", "héllo\n");
    const state = await readFileState(files, "Deep/Folder/Note.md");
    expect(state).toMatchObject({ text: "héllo\n", mtime: written.mtime, size: written.size });
    expect(written.size).toBe(7);
    // The file id, where the port has one, is the written file's.
    expect(await files.stat("Deep/Folder/Note.md")).toEqual({
      kind: "file",
      mtime: written.mtime,
      size: 7,
      id: written.id,
    });
    expect(state?.id).toBe(written.id);
    expect((await files.stat("Deep"))?.kind).toBe("dir");
    expect(await files.list("Deep")).toEqual([{ name: "Folder", kind: "dir" }]);
    expect((await files.list(""))?.map((e) => e.name)).toEqual(["Deep"]);
    // A file is not a folder, and a folder is not a file.
    expect(await files.list("Deep/Folder/Note.md")).toBeNull();
    expect(await files.read("Deep/Folder/Note.md/x")).toBeNull();
    await expect(files.read("Deep")).rejects.toThrow();

    // Not UTF-8: the text is null, the bytes are kept.
    await files.write("bin.md", new Uint8Array([0xff, 0xfe, 0x00]));
    const bin = await readFileState(files, "bin.md");
    expect(bin?.text).toBeNull();
    expect([...bin!.bytes]).toEqual([0xff, 0xfe, 0x00]);
  });

  test("a file is replaced only while it is as it was seen", async () => {
    const files = make();
    expect(await writeIfUnchanged(files, "A.md", "new", null)).not.toBeNull();
    const seen = (await files.stat("A.md"))!;
    expect(await writeIfUnchanged(files, "A.md", "over a file", null)).toBeNull();
    await files.write("A.md", "by another program");
    expect(await writeIfUnchanged(files, "A.md", "lost", seen)).toBeNull();
    expect(await files.readText("A.md")).toBe("by another program");
  });

  test("replace writes over a file, and makes none", async () => {
    const files = make();
    expect(await files.replace("Folder/Note.md", "new")).toBeNull();
    expect(await files.list("")).toEqual([]);
    await files.write("Folder/Note.md", "old");
    const written = await files.replace("Folder/Note.md", "new");
    expect(await files.stat("Folder/Note.md")).toEqual({ kind: "file", ...written! });
    expect(await files.readText("Folder/Note.md")).toBe("new");
  });

  test("move refuses to overwrite and reports a missing source", async () => {
    const files = make();
    await files.write("A.md", "a");
    await files.write("B.md", "b");
    await expect(files.move("A.md", "B.md")).rejects.toThrow(/Refusing to overwrite/);
    expect(await files.move("Missing.md", "C.md")).toBe(false);
    expect(await files.move("A.md", "Sub/A.md")).toBe(true);
    expect(await files.readText("Sub/A.md")).toBe("a");
    expect(await files.stat("A.md")).toBeNull();
    // Folders move with their contents.
    expect(await files.move("Sub", "Other/Sub")).toBe(true);
    expect(await files.readText("Other/Sub/A.md")).toBe("a");
    // A case-only rename is not an overwrite.
    expect(await files.move("Other/Sub", "Other/sub")).toBe(true);
    expect((await files.list("Other"))?.map((e) => e.name)).toEqual(["sub"]);
    expect(await files.readText("Other/sub/A.md")).toBe("a");
  });

  test("remove, removeIfEmpty and mkdir", async () => {
    const files = make();
    await files.mkdir("Empty/Inner");
    expect(await files.removeIfEmpty("Empty")).toBe(false);
    expect(await files.removeIfEmpty("Empty/Inner")).toBe(true);
    await files.write("Empty/.DS_Store", "x");
    expect(await files.removeIfEmpty("Empty")).toBe(true);
    expect(await files.stat("Empty")).toBeNull();
    expect(await files.removeIfEmpty("Never")).toBe(true);

    await files.write("Tree/A.md", "a");
    await files.write("Tree/Sub/B.md", "b");
    await files.remove("Nothing.md");
    await files.remove("Tree/A.md");
    expect(await files.stat("Tree/A.md")).toBeNull();
    await expect(files.remove("Tree")).rejects.toThrow();
    await files.remove("Tree", { recursive: true });
    expect(await files.stat("Tree")).toBeNull();
  });

  test("contains: plain paths inside the folder only", async () => {
    const files = make();
    await files.write("attachments/a.png", "a");
    expect(await files.contains("attachments/a.png")).toBe(true);
    expect(await files.contains("attachments/new/b.png", { followLast: false })).toBe(true);
    for (const path of ["", "../x", "/etc/passwd", "a/../../x", "a//b", "a\\b", "C:/x"]) {
      expect(await files.contains(path)).toBe(false);
    }
  });

  test("watch reports changes until closed", async () => {
    const files = make();
    const seen: VaultChange[] = [];
    const watcher = await files.watch((changes) => seen.push(...changes));
    // Native watchers start asynchronously: write until something arrives.
    await waitFor(
      async () => {
        await files.write("Watched.md", String(Date.now()));
        return seen.length;
      },
      (n) => n > 0,
    );
    expect(seen.some((c) => c.type !== "rescan" && c.path === "Watched.md")).toBe(true);
    await watcher.close();
    seen.length = 0;
    await files.write("After.md", "x");
    // Proves nothing is reported, so a short wait is all there is to do.
    await new Promise((r) => setTimeout(r, 100));
    expect(seen.filter((c) => c.type !== "rescan" && c.path === "After.md")).toEqual([]);
  });
});

test("handles: a file replaced while it is read gives its new contents", async () => {
  let replace: (() => Promise<unknown>) | null = null;
  const files = handleVaultFiles(
    fakeDirectoryHandle({
      async beforeRead() {
        const run = replace;
        replace = null;
        await run?.();
      },
    }),
  );
  await files.write("Note.md", "old");
  replace = () => files.write("Note.md", "newer");
  expect(await readFileState(files, "Note.md")).toMatchObject({ text: "newer", size: 5 });
  replace = () => files.write("Note.md", "newest");
  expect(await files.readText("Note.md")).toBe("newest");
});

test("node files: a file deleted while its new contents are written is not made again", async () => {
  const root = tempDir();
  const files = nodeVaultFiles(root, {
    hooks: { beforeRename: (_temp, target) => rmSync(target) },
  });
  writeFileSync(join(root, "Note.md"), "old");
  expect(await files.replace("Note.md", "new")).toBeNull();
  expect(readdirSync(root)).toEqual([]);
});

test("node files: contains holds for a root given through a link", async () => {
  // Another spelling of the same folder than the native realpath gives (a link here; on Windows
  // also an 8.3 short name such as RUNNER~1).
  const base = tempDir();
  const real = join(base, "vault");
  mkdirSync(real);
  const link = join(base, "link");
  symlinkSync(real, link, "junction");
  const files = nodeVaultFiles(link);
  await files.write("attachments/a.png", "a");
  expect(await files.contains("attachments/a.png")).toBe(true);
  expect(await files.contains("attachments/new/b.png", { followLast: false })).toBe(true);
  expect(await files.contains("../x")).toBe(false);
});

// Only a disk that tells `a.md` from `A.md` can hold both (Linux; not macOS or Windows by default).
const caseSensitive = (() => {
  const dir = tempDir();
  writeFileSync(join(dir, "a"), "");
  return !existsSync(join(dir, "A"));
})();

test.skipIf(!caseSensitive)(
  "node files: a rename differing only in case keeps another file",
  async () => {
    const root = join(tempDir(), "vault");
    mkdirSync(root);
    const files = nodeVaultFiles(root);
    await files.write("a.md", "a");
    await files.write("A.md", "A");
    await expect(files.move("a.md", "A.md")).rejects.toThrow(/Refusing to overwrite/);
    expect(await files.readText("a.md")).toBe("a");
    expect(await files.readText("A.md")).toBe("A");
  },
);

// OPFS tells names apart by case wherever it runs.
test.each([true, false])(
  "handle files (move: %p): a rename differing only in case keeps another file",
  async (move) => {
    const files = handleVaultFiles(fakeDirectoryHandle({ move }));
    await files.write("a.md", "a");
    await files.write("A.md", "A");
    await expect(files.move("a.md", "A.md")).rejects.toThrow(/Refusing to overwrite/);
    expect(await files.readText("a.md")).toBe("a");
    expect(await files.readText("A.md")).toBe("A");
  },
);
