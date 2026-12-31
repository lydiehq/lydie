import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openVault } from "@lydie/bridge-fs";
import { parse } from "@lydie/markdown";

import { seedDemo } from "./demo.ts";

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "lydie-demo-test-"));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// Keeps the demo valid as the contract changes, and checks that every link in it resolves.
// Some 80 documents through a real vault: seconds on a busy CI runner, past the 5 s default.
test("the demo workspace seeds into a folder", async () => {
  const folder = tempDir();
  const vault = await openVault({ folder, dataDir: tempDir(), watch: false });
  try {
    const result = await seedDemo(vault.runtime.ops, {
      workspaceId: vault.workspaceId,
      today: "2026-03-10",
    });
    await vault.bridge.idle();
    expect(result.databases).toBe(5);
    expect(result.documents).toBeGreaterThan(80);

    const { links } = await vault.runtime.ops.doc.unresolvedLinks({
      workspaceId: vault.workspaceId,
    });
    expect(links).toEqual([]);
    expect(existsSync(join(folder, "Tasks", "Tasks.base"))).toBe(true);
    expect(existsSync(join(folder, "Daily notes", "2026-03-10.md"))).toBe(true);
    // The two-way relation reached the project's file.
    expect(readFileSync(join(folder, "Projects", "Kitchen renovation.md"), "utf8")).toContain(
      '"[[Tasks/Book the skip]]"',
    );
    // A line break in a paragraph shows as one, so the text here is not wrapped as code is.
    const wrapped: string[] = [];
    for (const file of readdirSync(folder, { recursive: true, encoding: "utf8" })) {
      if (!file.endsWith(".md")) continue;
      parse(readFileSync(join(folder, file), "utf8")).doc.descendants((node) => {
        if (node.type.name === "blockquote" || node.type.spec.code) return false;
        if (node.isText && /[^\n]{70}\n/.test(node.text!)) wrapped.push(`${file}: ${node.text}`);
        return true;
      });
    }
    expect(wrapped).toEqual([]);
  } finally {
    await vault.close();
  }
}, 30_000);
