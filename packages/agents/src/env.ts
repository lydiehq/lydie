// The environment agents start in. An app opened from the Dock or a launcher does not have the
// PATH a terminal has (nvm, Homebrew, ~/.local/bin), and that is where `npx` and the agents'
// own commands are, so the PATH is read once from the person's login shell.
import { execFile } from "node:child_process";
import { delimiter } from "node:path";

const MARK = "__LYDIE_ENV__";

// The PATH line of `env` between the marks: a shell's start-up files may print around them.
export function pathFromShellOutput(output: string): string | null {
  const start = output.indexOf(MARK);
  const end = output.lastIndexOf(MARK);
  if (start < 0 || end <= start) return null;
  for (const line of output.slice(start + MARK.length, end).split("\n")) {
    if (line.startsWith("PATH=")) return line.slice("PATH=".length).trim() || null;
  }
  return null;
}

export function mergePaths(...paths: (string | null | undefined)[]): string {
  const seen = new Set<string>();
  for (const path of paths) {
    for (const part of (path ?? "").split(delimiter)) if (part) seen.add(part);
  }
  return [...seen].join(delimiter);
}

function shellPath(shell: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      shell,
      ["-ilc", `echo ${MARK}; command env; echo ${MARK}`],
      { timeout: 5000, encoding: "utf8" },
      (error, stdout) => resolve(error ? null : pathFromShellOutput(stdout)),
    );
  });
}

let cached: Promise<string | null> | null = null;

// `process.env` with the login shell's PATH in front (asked once per run; the shell's own start-up
// can take a second).
export async function terminalEnv(
  base: NodeJS.ProcessEnv = process.env,
): Promise<NodeJS.ProcessEnv> {
  if (process.platform === "win32") return { ...base };
  cached ??= shellPath(base.SHELL || "/bin/sh");
  return { ...base, PATH: mergePaths(await cached, base.PATH) };
}
