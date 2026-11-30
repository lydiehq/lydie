import { describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { escapeCmdArgument, launchFor, resolveCommand, spawnCommand } from "./command.ts";

// A fake Windows file system: the files that exist (case-insensitively, as on NTFS).
function windowsFiles(...files: string[]) {
  const set = new Set(files.map((file) => file.toLowerCase()));
  return (path: string) => set.has(path.toLowerCase());
}

describe("resolveCommand on Windows", () => {
  const npmDir = "C:\\Users\\maya\\AppData\\Roaming\\npm";
  const nodeDir = "C:\\Program Files\\nodejs";
  const env = { Path: `${nodeDir};${npmDir}`, PATHEXT: ".COM;.EXE;.BAT;.CMD;.VBS;.JS" };

  it("finds an npm shim through PATHEXT", () => {
    const isExecutable = windowsFiles(`${nodeDir}\\npx.cmd`, `${npmDir}\\claude.cmd`);
    expect(resolveCommand("npx", { env, platform: "win32", isExecutable })).toBe(
      `${nodeDir}\\npx.cmd`,
    );
    expect(resolveCommand("claude", { env, platform: "win32", isExecutable })).toBe(
      `${npmDir}\\claude.cmd`,
    );
  });

  it("takes PATH order first, then PATHEXT order", () => {
    const isExecutable = windowsFiles(
      `${nodeDir}\\opencode.cmd`,
      `${npmDir}\\opencode.exe`,
      `${npmDir}\\opencode.ps1`,
    );
    expect(resolveCommand("opencode", { env, platform: "win32", isExecutable })).toBe(
      `${nodeDir}\\opencode.cmd`,
    );
    const later = windowsFiles(`${npmDir}\\opencode.cmd`, `${npmDir}\\opencode.exe`);
    expect(resolveCommand("opencode", { env, platform: "win32", isExecutable: later })).toBe(
      `${npmDir}\\opencode.exe`,
    );
  });

  it("does not start a PowerShell script (not in PATHEXT)", () => {
    const isExecutable = windowsFiles(`${npmDir}\\codex.ps1`);
    expect(resolveCommand("codex", { env, platform: "win32", isExecutable })).toBeNull();
  });

  it("reads PATH and PATHEXT in any case, with quoted entries and a default PATHEXT", () => {
    const isExecutable = windowsFiles(`${npmDir}\\codex.cmd`);
    expect(
      resolveCommand("codex", { env: { PATH: `"${npmDir}";` }, platform: "win32", isExecutable }),
    ).toBe(`${npmDir}\\codex.cmd`);
    // A copy of the environment with PATH set again: the exact name wins.
    expect(
      resolveCommand("codex", {
        env: { Path: "C:\\Windows", PATH: npmDir },
        platform: "win32",
        isExecutable,
      }),
    ).toBe(`${npmDir}\\codex.cmd`);
  });

  it("takes a name that has its extension, and paths", () => {
    const isExecutable = windowsFiles(`${npmDir}\\codex.cmd`, "D:\\tools\\agent.exe");
    expect(resolveCommand("codex.cmd", { env, platform: "win32", isExecutable })).toBe(
      `${npmDir}\\codex.cmd`,
    );
    expect(resolveCommand("D:\\tools\\agent", { env, platform: "win32", isExecutable })).toBe(
      "D:\\tools\\agent.exe",
    );
    expect(resolveCommand("D:\\tools\\agent.exe", { env, platform: "win32", isExecutable })).toBe(
      "D:\\tools\\agent.exe",
    );
  });

  it("says when nothing is installed", () => {
    expect(resolveCommand("npx", { env, platform: "win32", isExecutable: () => false })).toBeNull();
    expect(resolveCommand("npx", { env: {}, platform: "win32", isExecutable: () => true })).toBe(
      null,
    );
  });
});

// Execute bits on real files: not a thing on Windows.
describe.skipIf(process.platform === "win32")("resolveCommand on macOS and Linux", () => {
  it("finds an executable on PATH, in order, and skips files that are not executable", () => {
    const dir = mkdtempSync(join(tmpdir(), "lydie-command-"));
    const first = join(dir, "a");
    const second = join(dir, "b");
    try {
      mkdirSync(first);
      mkdirSync(second);
      writeFileSync(join(first, "agent"), "#!/bin/sh\n");
      writeFileSync(join(second, "agent"), "#!/bin/sh\n");
      chmodSync(join(second, "agent"), 0o755);
      const env = { PATH: `${first}:${second}` };
      expect(resolveCommand("agent", { env, platform: "posix" })).toBe(join(second, "agent"));
      chmodSync(join(first, "agent"), 0o755);
      expect(resolveCommand("agent", { env, platform: "posix" })).toBe(join(first, "agent"));
      expect(resolveCommand("missing", { env, platform: "posix" })).toBeNull();
      expect(resolveCommand(join(second, "agent"), { env: {}, platform: "posix" })).toBe(
        join(second, "agent"),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("launchFor", () => {
  it("starts executables directly", () => {
    expect(launchFor("/usr/local/bin/npx", ["-y", "a b"], { platform: "posix" })).toEqual({
      file: "/usr/local/bin/npx",
      args: ["-y", "a b"],
    });
    expect(launchFor("C:\\bin\\opencode.exe", ["acp"], { platform: "win32" })).toEqual({
      file: "C:\\bin\\opencode.exe",
      args: ["acp"],
    });
  });

  it("runs .cmd shims through cmd.exe with every argument escaped", () => {
    const launch = launchFor(
      "C:\\Program Files\\nodejs\\npx.cmd",
      ["-y", "@agentclientprotocol/claude-agent-acp"],
      { platform: "win32", env: { ComSpec: "C:\\Windows\\system32\\cmd.exe" } },
    );
    expect(launch.file).toBe("C:\\Windows\\system32\\cmd.exe");
    expect(launch.windowsVerbatimArguments).toBe(true);
    expect(launch.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(launch.args[3]).toBe(
      '"^"C:\\Program^ Files\\nodejs\\npx.cmd^" ^^^"-y^^^" ^^^"@agentclientprotocol/claude-agent-acp^^^""',
    );
  });

  it("leaves no metacharacter unescaped", () => {
    for (const arg of ["a & calc.exe", "x | y", "> out", '"quoted"', "100%", "a^b", "(x)"]) {
      const escaped = escapeCmdArgument(arg, false);
      // Every metacharacter is preceded by a caret.
      expect(/(^|[^^])[&|<>()%!"]/.test(escaped.replace(/\^\^/g, ""))).toBe(false);
    }
    expect(escapeCmdArgument('say "hi"', false)).toBe('^"say^ \\^"hi\\^"^"');
    expect(escapeCmdArgument("C:\\dir\\", false)).toBe('^"C:\\dir\\\\^"');
  });
});

describe("spawnCommand", () => {
  it("returns null for a command that is not installed", () => {
    expect(
      spawnCommand("lydie-no-such-command", [], { cwd: tmpdir(), env: { PATH: tmpdir() } }),
    ).toBeNull();
  });
});
