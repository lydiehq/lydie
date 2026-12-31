// Folders in the system's temporary one, which go when the run ends. Those of a run that was stopped go when
// the next one starts: a fuzzer is too busy to hear a signal, and one that listens for it would not stop.
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const OURS = /^(?:cargo-mutants-)?plume-(?:rs|yjs|case|mutants)-(?:(\d+)-)?/;
const HOUR = 3_600_000;

// Windows refuses while a virus scanner reads what was just written: a second of tries, and then the error.
export const remove = (path: string) =>
  rmSync(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });

function isRunning(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function sweep(dir = tmpdir()) {
  for (const name of readdirSync(dir)) {
    const match = OURS.exec(name);
    if (!match) continue;
    const path = join(dir, name);
    const age = Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
    if (match[1] ? !isRunning(Number(match[1])) : age > HOUR) remove(path);
  }
}

let made: string[] | undefined;

export const clear = () => made?.forEach(remove);

// `name`: rs, yjs or mutants.
export function temporary(name: string): string {
  if (!made) {
    made = [];
    sweep();
    process.on("exit", clear);
  }
  const dir = mkdtempSync(join(tmpdir(), `plume-${name}-${process.pid}-`));
  made.push(dir);
  return dir;
}
