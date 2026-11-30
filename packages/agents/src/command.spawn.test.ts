// The real thing: a `.cmd` shim started with awkward arguments (Windows only), and a stopped
// agent taking what it started with it (every system).
import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { killTree, spawnCommand } from "./command.ts";

const windows = process.platform === "win32";
let dir: string | null = null;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

function output(child: NonNullable<ReturnType<typeof spawnCommand>>): Promise<string> {
  return new Promise((done, fail) => {
    let text = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (text += chunk));
    child.once("error", fail);
    child.once("close", () => done(text));
  });
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("spawnCommand", () => {
  it.skipIf(!windows)(
    "starts an npm-style .cmd shim and passes every argument intact",
    async () => {
      dir = mkdtempSync(join(tmpdir(), "lydie shim "));
      writeFileSync(
        join(dir, "print.js"),
        "process.stdout.write(JSON.stringify(process.argv.slice(2)))",
      );
      // What npm's cmd-shim writes: run a script with `%*`.
      writeFileSync(join(dir, "fake-agent.cmd"), `@"${process.execPath}" "%~dp0\\print.js" %*\r\n`);
      const args = [
        "-y",
        "a b",
        'say "hi"',
        "a&b",
        "x|y",
        "<in>",
        "(p)",
        "c:\\dir\\",
        "^caret",
        "!bang!",
      ];
      const child = spawnCommand("fake-agent", args, {
        cwd: dir,
        env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH ?? ""}` },
      });
      expect(child).not.toBeNull();
      expect(JSON.parse(await output(child!))).toEqual(args);
    },
  );

  it("stops the process and the ones it started", async () => {
    dir = mkdtempSync(join(tmpdir(), "lydie-tree-"));
    const pidFile = join(dir, "grandchild.pid");
    writeFileSync(
      join(dir, "grandchild.js"),
      `require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`,
    );
    // A wrapper that keeps running while its child does, as npx does.
    let command: string;
    if (windows) {
      command = join(dir, "wrapper.cmd");
      writeFileSync(command, `@"${process.execPath}" "%~dp0\\grandchild.js"\r\n`);
    } else {
      command = join(dir, "wrapper.sh");
      writeFileSync(command, `#!/bin/sh\n"${process.execPath}" "${join(dir, "grandchild.js")}"\n`);
      chmodSync(command, 0o755);
    }
    const child = spawnCommand(command, [], { cwd: dir, env: { ...process.env } });
    expect(child).not.toBeNull();
    const exited = new Promise((done) => child!.once("exit", done));
    let grandchild = 0;
    for (let i = 0; i < 200 && !grandchild; i++) {
      await new Promise((wait) => setTimeout(wait, 50));
      try {
        grandchild = Number(readFileSync(pidFile, "utf8"));
      } catch {
        // Not started yet.
      }
    }
    expect(grandchild).toBeGreaterThan(0);
    killTree(child!);
    await exited;
    for (let i = 0; i < 100 && alive(grandchild); i++) {
      await new Promise((wait) => setTimeout(wait, 50));
    }
    expect(alive(grandchild)).toBe(false);
  });
});
