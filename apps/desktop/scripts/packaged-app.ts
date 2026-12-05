// Running a packaged app from a script and looking at what it did (smoke.ts, update-test.ts). The
// fuses block Playwright on it, so scripts go by its output, its files and its exit code.
// No dependencies: the release workflow's smoke jobs check out only these scripts.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export type RunningApp = {
  output(): string;
  // undefined while it runs.
  exitCode(): number | null | undefined;
  readonly exited: Promise<number | null>;
  kill(): void;
};

// Starts the app and passes its output on.
export function startApp(
  executable: string,
  args: readonly string[],
  env: Record<string, string>,
): RunningApp {
  const child = spawn(executable, args, {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  let exitCode: number | null | undefined;
  const onOutput = (chunk: Buffer) => {
    const text = chunk.toString();
    output += text;
    process.stdout.write(text);
  };
  child.stdout.on("data", onOutput);
  child.stderr.on("data", onOutput);
  const exited = new Promise<number | null>((done) => {
    child.on("exit", (code) => {
      exitCode = code;
      done(code);
    });
    child.on("error", (error) => {
      output += `\n${error}`;
      exitCode = null;
      done(null);
    });
  });
  return {
    output: () => output,
    exitCode: () => exitCode,
    exited,
    kill() {
      if (exitCode !== undefined || !child.pid) return;
      if (process.platform === "win32") {
        spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"]);
      } else {
        child.kill("SIGKILL");
      }
    },
  };
}

// The bytes of the profile's folder databases and their write-ahead logs, where an indexed note's
// text is. (Read as files: bun:sqlite's SQLite cannot parse the schema's triggers.)
export function databaseText(userData: string): string {
  const dir = join(userData, "workspaces");
  if (!existsSync(dir)) return "";
  let text = "";
  for (const name of readdirSync(dir).filter((n) => /\.sqlite(-wal)?$/.test(n))) {
    try {
      text += readFileSync(join(dir, name), "latin1");
    } catch {
      // Being created: try again.
    }
  }
  return text;
}

// Lines that mean a part of the app did not load or the folder was not served.
export function errorLines(output: string): string[] {
  return output
    .split(/\r?\n/)
    .filter((line) =>
      /\[lydie\] could not|\[vault\]|Error: Cannot find module|ERR_DLOPEN/.test(line),
    );
}

// A file at the top of an asar archive, or null. The archive starts with two pickles: the size of
// the header pickle, then the header (its payload size, the JSON's length, the JSON); file data
// follows it, at each entry's `offset`.
export function readAsarFile(archive: string, name: string): string | null {
  if (!existsSync(archive)) return null;
  const bytes = readFileSync(archive);
  const headerSize = bytes.readUInt32LE(4);
  const jsonLength = bytes.readUInt32LE(12);
  const header = JSON.parse(bytes.subarray(16, 16 + jsonLength).toString("utf8")) as {
    files: Record<string, { offset?: string; size?: number }>;
  };
  const entry = header.files[name];
  if (entry?.offset === undefined || entry.size === undefined) return null;
  const start = 8 + headerSize + Number(entry.offset);
  return bytes.subarray(start, start + entry.size).toString("utf8");
}
