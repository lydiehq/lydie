// Path rules a folder meets on Windows, checked on every OS with `path.win32`: confinement across
// drives, shares, case and `\\?\` prefixes; watcher paths become forward-slash keys; names
// Windows cannot hold; retries while another program holds a file.
import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { fileNameFor } from "@lydie/contract";

import { canonicalFolder, isInside, relativeKey, retryLocked } from "./node-files.ts";
import { isPlainRelativePath, isWindowsSafeName } from "./paths.ts";
import { cleanup, openTestVault, tempDir, writeFixture } from "./test-utils.ts";
import type { Vault } from "./vault.ts";

afterEach(cleanup);

async function idOf(vault: Vault, title: string): Promise<string> {
  const tree = await vault.store.listTree(vault.workspaceId, { includeDeleted: true });
  const found = tree.find((t) => t.title === title);
  if (!found) throw new Error(`No document "${title}"`);
  return found.id;
}

const read = (folder: string, name: string) => readFileSync(path.join(folder, name), "utf8");

const { win32, posix } = path;

describe("isInside on Windows", () => {
  const root = "C:\\Users\\ada\\Notes";
  test.each([
    ["the root itself", root, true],
    ["a file below", "C:\\Users\\ada\\Notes\\Ideas\\One.md", true],
    ["another case of the drive and folders", "c:\\users\\ADA\\notes\\One.md", true],
    ["a name starting with two dots", "C:\\Users\\ada\\Notes\\..hidden.md", true],
    ["a \\\\?\\ prefix", "\\\\?\\C:\\Users\\ada\\Notes\\One.md", true],
    ["the parent", "C:\\Users\\ada", false],
    ["a sibling sharing the prefix", "C:\\Users\\ada\\Notes2\\One.md", false],
    ["another drive", "D:\\Users\\ada\\Notes\\One.md", false],
    ["a share", "\\\\server\\share\\Notes\\One.md", false],
    ["climbing out", "C:\\Users\\ada\\Notes\\..\\Secrets\\key", false],
  ])("%s", (_, target, inside) => {
    expect(isInside(root, target, win32)).toBe(inside);
  });

  test("a share root", () => {
    const share = "\\\\server\\share\\Notes";
    expect(isInside(share, "\\\\server\\share\\Notes\\a.md", win32)).toBe(true);
    expect(isInside(share, "\\\\?\\UNC\\server\\share\\Notes\\a.md", win32)).toBe(true);
    expect(isInside(share, "\\\\other\\share\\Notes\\a.md", win32)).toBe(false);
  });
});

describe("relativeKey", () => {
  test("Windows paths become keys with forward slashes", () => {
    const root = "C:\\Notes";
    expect(relativeKey(root, "C:\\Notes\\Ideas\\One.md", win32)).toBe("Ideas/One.md");
    expect(relativeKey(root, "c:\\notes\\Ideas\\One.md", win32)).toBe("Ideas/One.md");
    expect(relativeKey(root, "C:\\Notes", win32)).toBe("");
    expect(relativeKey(root, "C:\\Other\\One.md", win32)).toBeNull();
    expect(relativeKey(root, "D:\\Notes\\One.md", win32)).toBeNull();
  });

  test("POSIX paths", () => {
    expect(relativeKey("/v", "/v/a/b.md", posix)).toBe("a/b.md");
    expect(relativeKey("/v", "/v/..b.md", posix)).toBe("..b.md");
    expect(relativeKey("/v", "/w/b.md", posix)).toBeNull();
  });
});

describe("paths from .lydie/ on Windows", () => {
  test.each([
    "attachments/a:b.png",
    "attachments/file.png:stream",
    "CON/a.png",
    "attachments/nul.png",
    "attachments/com1",
    "attachments/trailing.",
    "attachments/trailing ",
    "C:/x.png",
    "a\\b.png",
  ])("refuses %s", (value) => {
    expect(isPlainRelativePath(value, "win32")).toBe(false);
  });

  test("keeps ordinary names, and the Windows-only rules apply only there", () => {
    expect(isPlainRelativePath("attachments/Console notes.png", "win32")).toBe(true);
    expect(isPlainRelativePath(".trash/Ideas/con.txt.md", "win32")).toBe(false);
    expect(isPlainRelativePath("attachments/a:b.png", "darwin")).toBe(true);
    expect(isWindowsSafeName("COM10")).toBe(true);
    expect(isWindowsSafeName("lpt1.md")).toBe(false);
  });
});

describe("names made from titles", () => {
  test.each([
    ["CON", "CON-"],
    ["nul", "nul-"],
    ["Com1", "Com1-"],
    ["LPT9.txt", "LPT9-.txt"],
    ["aux ", "aux-"],
    ["Console", "Console"],
    ["COM10", "COM10"],
    ['a<b>c:d"e/f\\g|h?i*j', "a-b-c-d-e-f-g-h-i-j"],
    ["tab\there", "tab-here"],
    ["Ends with dots...", "Ends with dots"],
    ["  spaced  ", "spaced"],
  ])("%j → %j", (title, name) => {
    const made = fileNameFor(title);
    expect(made).toBe(name);
    expect(isWindowsSafeName(made)).toBe(true);
    expect(isWindowsSafeName(`${made}.md`)).toBe(true);
  });

  test("a long title is cut without leaving a trailing dot or space", () => {
    const made = fileNameFor(`${"a".repeat(198)}. b`);
    expect(made).toBe("a".repeat(198));
    expect(isWindowsSafeName(made)).toBe(true);
  });

  test("a page titled CON gets a file Windows can hold, and the title follows it", async () => {
    const folder = tempDir();
    const vault = await openTestVault(folder);
    const { id } = await vault.runtime.ops.doc.create({
      workspaceId: vault.workspaceId,
      title: "CON",
      parentId: null,
    });
    await vault.bridge.idle();
    expect(readdirSync(folder).filter((n) => n.endsWith(".md"))).toEqual(["CON-.md"]);
    expect((await vault.store.getDoc(id))!.document.title).toBe("CON-");
  });
});

// Names macOS and Linux allow but Windows does not: a folder written there is indexed as it is,
// and its files are kept as they are named.
describe.skipIf(process.platform === "win32")("files named for macOS or Linux only", () => {
  test("are indexed, edited and renamed", async () => {
    const folder = tempDir();
    writeFixture(folder, "a:b.md", "colon\n");
    writeFixture(folder, "CON.md", "device\n");
    writeFixture(folder, "Ends with space .md", "space\n");
    writeFixture(folder, "Q?.md", "question\n");
    const vault = await openTestVault(folder);
    expect(vault.index.documents).toBe(4);
    const colon = await idOf(vault, "a:b");
    expect((await vault.store.getDoc(colon))!.document.title).toBe("a:b");
    await vault.runtime.ops.doc.updateBody({ id: colon, markdown: "edited\n" });
    await vault.bridge.idle();
    expect(read(folder, "a:b.md")).toBe("edited\n");
    await vault.runtime.ops.doc.rename({ id: await idOf(vault, "CON"), title: "CON" });
    await vault.runtime.ops.doc.rename({ id: await idOf(vault, "Q?"), title: "Q? renamed" });
    await vault.bridge.idle();
    expect(
      readdirSync(folder)
        .filter((n) => n.endsWith(".md"))
        .sort(),
    ).toEqual(["CON.md", "Ends with space .md", "Q- renamed.md", "a:b.md"].sort());
  });
});

describe("retryLocked", () => {
  const locked = (code: string) => Object.assign(new Error(code), { code });

  test("retries a locked file on Windows until it is free", async () => {
    let calls = 0;
    const result = await retryLocked(
      async () => {
        calls++;
        if (calls < 3) throw locked(calls === 1 ? "EBUSY" : "EPERM");
        return "done";
      },
      { platform: "win32", delays: [1, 1, 1] },
    );
    expect(result).toBe("done");
    expect(calls).toBe(3);
  });

  test("gives up after the last delay", async () => {
    let calls = 0;
    const attempt = retryLocked(
      async () => {
        calls++;
        throw locked("EACCES");
      },
      { platform: "win32", delays: [1, 1] },
    );
    await expect(attempt).rejects.toThrow("EACCES");
    expect(calls).toBe(3);
  });

  test("does not retry elsewhere, or other errors", async () => {
    for (const [platform, code] of [
      ["darwin", "EBUSY"],
      ["linux", "EPERM"],
      ["win32", "ENOENT"],
    ] as const) {
      let calls = 0;
      const attempt = retryLocked(
        async () => {
          calls++;
          throw locked(code);
        },
        { platform, delays: [1, 1] },
      );
      await expect(attempt).rejects.toThrow(code);
      expect(calls).toBe(1);
    }
  });
});

describe("canonicalFolder", () => {
  test("resolves a relative path and symlinks to the folder's real path", () => {
    const folder = tempDir();
    expect(canonicalFolder(folder)).toBe(canonicalFolder(path.relative(process.cwd(), folder)));
  });

  test.skipIf(process.platform !== "win32")("on Windows, any case names the same folder", () => {
    const folder = canonicalFolder(tempDir());
    expect(canonicalFolder(folder.toLowerCase())).toBe(folder);
    expect(canonicalFolder(folder.toUpperCase())).toBe(folder);
  });
});
