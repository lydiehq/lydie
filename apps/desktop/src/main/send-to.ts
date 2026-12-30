// Handing a page to a shortcut or a program on this computer (`platform.sendTo`). Electron-free:
// the dialogs, the process and the saved list are passed in. This runs programs for the page,
// so the rules are here and not in the page: a target exists only once the person has agreed to
// it in a dialog of the system's, a program is the file they picked there, and a run names a
// saved target by id. Nothing is ever put through a shell.
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { PlatformError } from "@lydie/platform";
import type { SendFile, SendPart, SendResult, SendTarget, SendTargetInput } from "@lydie/platform";

export const SHORTCUTS_CLI = "/usr/bin/shortcuts";
const PREFIX = "send-";
const KEEP_MS = 60 * 60 * 1000;
const MAX_OUTPUT = 4000;
const MAX_TARGETS = 50;

export type Exec = (
  file: string,
  args: readonly string[],
) => Promise<{ code: number | null; output: string }>;

export type SendToOptions = {
  platform: NodeJS.Platform;
  load(): SendTarget[];
  save(targets: SendTarget[]): void;
  // A yes/no question in a dialog of the system's.
  confirm(message: string, detail: string): Promise<boolean>;
  // The system's file picker; null when cancelled.
  pickProgram(): Promise<string | null>;
  exec: Exec;
  // A folder of the app's own for the files of a run.
  dir: string;
  now?: () => number;
};

const PLACEHOLDER = /\{(json|pdf|markdown)\}/g;

// A program's arguments with the files' paths in place of `{json}`, `{pdf}` and `{markdown}`; a
// placeholder for a file that was not sent becomes nothing. Without arguments: the files in order.
export function commandArgs(
  args: readonly string[],
  paths: ReadonlyMap<SendPart, string>,
): string[] {
  if (args.length === 0) return [...paths.values()];
  return args
    .map((arg) => arg.replace(PLACEHOLDER, (_all, part: SendPart) => paths.get(part) ?? ""))
    .filter((arg) => arg !== "");
}

// "Invoice 14.pdf", without what a file name cannot have, and never a path.
export function safeFileName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|]|\p{Cc}/gu, "-")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 200);
  return cleaned || "page";
}

export class SendTo {
  constructor(private readonly options: SendToOptions) {}

  get shortcuts(): boolean {
    return this.options.platform === "darwin";
  }

  targets(): SendTarget[] {
    return this.options.load();
  }

  async add(input: SendTargetInput): Promise<SendTarget | null> {
    const { options } = this;
    const targets = options.load();
    if (targets.length >= MAX_TARGETS)
      throw new PlatformError("invalid-argument", "Too many targets");
    const name = input.name.trim();
    if (!name) throw new PlatformError("invalid-argument", "A target needs a name");
    if (input.parts.length === 0) throw new PlatformError("invalid-argument", "Nothing to send");
    let target: SendTarget;
    if (input.kind === "shortcut") {
      if (!this.shortcuts) throw new PlatformError("unavailable", "Shortcuts need macOS");
      const shortcut = input.shortcut.trim();
      if (!shortcut) throw new PlatformError("invalid-argument", "Name the shortcut");
      const agreed = await options.confirm(
        `Let Lydie run the shortcut “${shortcut}”?`,
        "Pages you send to it are given to the shortcut as files. Lydie runs it only when you choose “Send to”.",
      );
      if (!agreed) return null;
      target = {
        id: crypto.randomUUID(),
        name,
        kind: "shortcut",
        target: shortcut,
        args: [],
        parts: [...input.parts],
      };
    } else {
      const program = await options.pickProgram();
      if (!program) return null;
      const agreed = await options.confirm(
        `Let Lydie run this program?`,
        `${[program, ...input.args].join(" ")}\n\nPages you send to it are given to the program as files. Lydie runs it only when you choose “Send to”.`,
      );
      if (!agreed) return null;
      target = {
        id: crypto.randomUUID(),
        name,
        kind: "command",
        target: program,
        args: [...input.args],
        parts: [...input.parts],
      };
    }
    options.save([...options.load(), target]);
    return target;
  }

  remove(id: string): void {
    this.options.save(this.options.load().filter((target) => target.id !== id));
  }

  async run(id: string, files: readonly SendFile[]): Promise<SendResult> {
    const { options } = this;
    const target = options.load().find((t) => t.id === id);
    if (!target) throw new PlatformError("not-found", "This target was removed");
    if (target.kind === "shortcut" && !this.shortcuts) {
      throw new PlatformError("unavailable", "Shortcuts need macOS");
    }
    await this.sweep();
    await mkdir(options.dir, { recursive: true });
    const dir = await mkdtemp(join(options.dir, PREFIX));
    const paths = new Map<SendPart, string>();
    for (const part of target.parts) {
      const file = files.find((f) => f.part === part);
      if (!file) continue;
      const path = join(dir, safeFileName(file.name));
      await writeFile(path, file.content);
      paths.set(part, path);
    }
    if (paths.size === 0) throw new PlatformError("invalid-argument", "Nothing to send");
    const { code, output } =
      target.kind === "shortcut"
        ? await options.exec(SHORTCUTS_CLI, [
            "run",
            target.target,
            ...[...paths.values()].flatMap((path) => ["--input-path", path]),
          ])
        : await options.exec(target.target, commandArgs(target.args, paths));
    return { ok: code === 0, output: output.slice(0, MAX_OUTPUT) };
  }

  // The files of a run stay for a while (what was started may read them after it returns), and
  // go at a later run.
  private async sweep(): Promise<void> {
    const { dir } = this.options;
    const now = (this.options.now ?? Date.now)();
    const entries = await readdir(dir).catch(() => [] as string[]);
    await Promise.all(
      entries
        .filter((entry) => entry.startsWith(PREFIX))
        .map(async (entry) => {
          const path = join(dir, entry);
          const info = await stat(path).catch(() => null);
          if (info && now - info.mtimeMs > KEEP_MS)
            await rm(path, { recursive: true, force: true });
        }),
    );
  }
}
