// How an agent's command is found and started. On macOS and Linux, a command is an executable file
// on the PATH. On Windows, most agents are npm installs: `npx`, `claude` and `codex` are `.cmd`
// shims, which `spawn` cannot start without a shell (Node 20.12 and later refuse to try). So the
// command is looked up on the PATH with PATHEXT, and a `.cmd`/`.bat` runs through `cmd.exe` with
// every argument quoted and escaped, as cross-spawn does, never as an unescaped shell line.
import { spawn } from "node:child_process";
import type { ChildProcess, ChildProcessWithoutNullStreams } from "node:child_process";
import { statSync } from "node:fs";
import { posix, win32 } from "node:path";

export type CommandPlatform = "win32" | "posix";

export type ResolveOptions = {
  env: NodeJS.ProcessEnv;
  platform?: CommandPlatform;
  // Whether `path` is a file this platform can run (tests pass a fake file system).
  isExecutable?: (path: string) => boolean;
};

function hostPlatform(): CommandPlatform {
  return process.platform === "win32" ? "win32" : "posix";
}

function defaultIsExecutable(platform: CommandPlatform) {
  return (path: string) => {
    try {
      const stats = statSync(path);
      if (!stats.isFile()) return false;
      // Windows has no execute bit: the extension decides (PATHEXT).
      return platform === "win32" || (stats.mode & 0o111) !== 0;
    } catch {
      return false;
    }
  };
}

// Environment variable names are case-insensitive on Windows, and `process.env` copies keep
// whatever case they were given ("Path" is common). An exact name wins: `{ ...process.env, PATH }`
// has both, and the one added last is meant.
function envValue(env: NodeJS.ProcessEnv, name: string, platform: CommandPlatform) {
  if (platform !== "win32" || env[name] !== undefined) return env[name];
  const key = Object.keys(env).find((k) => k.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

// The full path of the file `command` starts, or null when there is none (not installed).
export function resolveCommand(command: string, options: ResolveOptions): string | null {
  const platform = options.platform ?? hostPlatform();
  const path = platform === "win32" ? win32 : posix;
  const isExecutable = options.isExecutable ?? defaultIsExecutable(platform);
  if (!command) return null;

  const extensions =
    platform === "win32"
      ? (envValue(options.env, "PATHEXT", platform) || DEFAULT_PATHEXT)
          .split(";")
          .filter(Boolean)
          .map((ext) => ext.toLowerCase())
      : [];
  // On Windows, `claude` is tried as claude.com, claude.exe, … in PATHEXT order; a name with
  // one of those extensions already is tried as it is first.
  const candidates = (base: string) => {
    if (platform !== "win32") return [base];
    const own = path.extname(base).toLowerCase();
    const named = own && extensions.includes(own) ? [base] : [];
    return [...named, ...extensions.map((ext) => base + ext)];
  };

  const hasDirectory = platform === "win32" ? /[\\/]/.test(command) : command.includes("/");
  if (hasDirectory || path.isAbsolute(command)) {
    return candidates(command).find(isExecutable) ?? null;
  }
  const dirs = (envValue(options.env, "PATH", platform) ?? "")
    .split(path.delimiter)
    // Windows PATH entries may be quoted.
    .map((dir) => dir.replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
  for (const dir of dirs) {
    const found = candidates(path.join(dir, command)).find(isExecutable);
    if (found) return found;
  }
  return null;
}

// cmd.exe's special characters, escaped with ^ (cross-spawn's set).
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

// One argument for `cmd.exe /d /s /c "…"`: quoted the way the C runtime (and Node) reads
// arguments back, then every cmd metacharacter escaped with ^, the quotes included: cmd then
// sees no quoted region, so nothing in an argument is ever read as `&`, `|` or a redirect.
export function escapeCmdArgument(arg: string, doubleEscape: boolean): string {
  let quoted = arg
    // Backslashes before a quote are doubled and the quote is escaped.
    .replace(/(\\*)"/g, '$1$1\\"')
    // Backslashes at the end are doubled (the closing quote follows them).
    .replace(/(\\*)$/, "$1$1");
  quoted = `"${quoted}"`.replace(CMD_META, "^$1");
  return doubleEscape ? quoted.replace(CMD_META, "^$1") : quoted;
}

export type Launch = {
  file: string;
  args: string[];
  // Passed as written (the cmd line is already quoted).
  windowsVerbatimArguments?: boolean;
};

// What to spawn for a resolved command. Only `.cmd`/`.bat` files go through cmd.exe.
export function launchFor(
  resolved: string,
  args: readonly string[],
  options: { platform?: CommandPlatform; env?: NodeJS.ProcessEnv } = {},
): Launch {
  const platform = options.platform ?? hostPlatform();
  if (platform !== "win32" || !/\.(cmd|bat)$/i.test(resolved)) {
    return { file: resolved, args: [...args] };
  }
  // A batch file's `%*` is parsed by cmd again, so its arguments are escaped twice. cross-spawn
  // does this for `node_modules\.bin` only; npm's global shims (`%APPDATA%\npm\claude.cmd`) and
  // Node's `npx.cmd` pass `%*` on the same way.
  const line = [
    escapeCmdArgument(resolved, false),
    ...args.map((arg) => escapeCmdArgument(arg, true)),
  ].join(" ");
  const comspec = envValue(options.env ?? process.env, "COMSPEC", platform) || "cmd.exe";
  return {
    file: comspec,
    args: ["/d", "/s", "/c", `"${line}"`],
    windowsVerbatimArguments: true,
  };
}

// Starts an agent's command, or returns null when it is not installed.
export function spawnCommand(
  command: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
): ChildProcessWithoutNullStreams | null {
  const resolved = resolveCommand(command, { env: options.env });
  if (!resolved) return null;
  const launch = launchFor(resolved, args, { env: options.env });
  // stdio is all pipes, so the streams exist (spawn's overloads lose that with the spread).
  return spawn(launch.file, launch.args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
    // No console window flashing up behind the app on Windows.
    windowsHide: true,
    ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    // Its own process group, so stopping it stops what it started (npx runs the agent as a
    // child of its own). Windows has no groups: `killTree` uses taskkill there.
    detached: process.platform !== "win32",
  }) as ChildProcessWithoutNullStreams;
}

// Stops a process and everything it started.
export function killTree(child: ChildProcess) {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    const taskkill = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    taskkill.once("error", () => child.kill());
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    child.kill();
  }
}
