import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { API } from "./core.ts";
import type { User } from "./core.ts";
import type { DeviceState, FromDevice, ToDevice } from "./device.ts";

const ID = /^---\n(?:[^\n]*\n)*?id: ([0-9a-f-]{36})\n/;

// A computer with a live folder: its process (device.ts), and another program's hands on its files.
export class Computer {
  readonly dir = mkdtempSync(join(tmpdir(), "lydie-live-"));
  readonly folder = join(this.dir, "folder");
  readonly copies: { id: string; path: string }[] = [];
  readonly errors: string[] = [];
  asked = 0;
  isOnline = true;
  started: Record<string, number> = {};
  private process: ChildProcess | null = null;
  private waiting: ((message: FromDevice) => void)[] = [];
  private readonly known = new Map<string, { mtime: number; size: number; text: string }>();

  constructor(
    readonly name: string,
    readonly user: User,
    private readonly workspaceId: string,
  ) {}

  async start(): Promise<void> {
    const config = {
      name: this.name,
      dir: this.dir,
      api: API,
      email: this.user.email,
      workspaceId: this.workspaceId,
    };
    const child = spawn(
      "bun",
      [join(import.meta.dir, process.env.LIVE_DEVICE ?? "device.ts"), JSON.stringify(config)],
      { stdio: ["ignore", "inherit", "inherit", "ipc"] },
    );
    this.process = child;
    const ready = this.next(child);
    child.on("message", (message: FromDevice) => this.heard(message));
    this.isOnline = true;
    const answer = await ready;
    if (answer.type === "ready") this.started = answer.ms;
  }

  private heard(message: FromDevice): void {
    if (message.type === "conflict") this.copies.push(message);
    else if (message.type === "error") this.errors.push(message.message);
    else if (message.type === "asked") this.asked = message.count;
    else this.waiting.shift()?.(message);
  }

  private next(child: ChildProcess): Promise<FromDevice> {
    return new Promise((resolve, reject) => {
      const gone = () => reject(new Error(`${this.name} ended`));
      child.once("exit", gone);
      this.waiting.push((message) => {
        child.off("exit", gone);
        resolve(message);
      });
    });
  }

  private ask(message: ToDevice): Promise<FromDevice> {
    const child = this.process!;
    const answer = this.next(child);
    child.send(message);
    return answer;
  }

  async setOnline(isOnline: boolean): Promise<void> {
    if (this.isOnline === isOnline) return;
    this.isOnline = isOnline;
    await this.ask({ type: isOnline ? "online" : "offline" });
  }

  async state(): Promise<DeviceState> {
    return (await this.ask({ type: "state" })) as FromDevice & { type: "state" };
  }

  async stop(): Promise<void> {
    const child = this.process!;
    const ended = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    await this.ask({ type: "stop" }).catch(() => {});
    await ended;
    this.process = null;
  }

  // As the system ends a process: nothing it was still to write lands.
  async kill(): Promise<void> {
    const child = this.process;
    if (!child) return;
    this.waiting = [];
    const ended = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.removeAllListeners("message");
    child.kill("SIGKILL");
    await ended;
    this.process = null;
  }

  async remove(): Promise<void> {
    await this.kill();
    rmSync(this.dir, { recursive: true, force: true });
  }

  // Every file but `.lydie/`, path → text.
  files(): Map<string, string> {
    const out = new Map<string, string>();
    const walk = (at: string) => {
      for (const entry of readdirSync(join(this.folder, at), { withFileTypes: true })) {
        const path = at ? `${at}/${entry.name}` : entry.name;
        if (path === ".lydie" || entry.name.includes(".lydie-tmp-")) continue;
        if (entry.isDirectory()) walk(path);
        else {
          const text = this.read(path);
          if (text !== null) out.set(path, text);
        }
      }
    };
    walk("");
    return out;
  }

  read(path: string): string | null {
    const at = join(this.folder, path);
    const seen = statSync(at, { throwIfNoEntry: false });
    if (!seen) return null;
    const known = this.known.get(path);
    if (known?.mtime === seen.mtimeMs && known.size === seen.size) return known.text;
    try {
      const text = readFileSync(at, "utf8");
      this.known.set(path, { mtime: seen.mtimeMs, size: seen.size, text });
      return text;
    } catch {
      return null;
    }
  }

  // Where each page's file is, by the id in it.
  paths(files = this.files()): Map<string, string> {
    const out = new Map<string, string>();
    for (const [path, text] of files) {
      const id = ID.exec(text)?.[1];
      if (id && !path.startsWith(".trash/")) out.set(id, path);
    }
    return out;
  }

  // As an editor saves: a new file over the old one, if that is still as it was read.
  edit(path: string, change: (text: string) => string | null): boolean {
    const at = join(this.folder, path);
    for (let attempt = 0; attempt < 20; attempt++) {
      const seen = statSync(at, { throwIfNoEntry: false });
      if (!seen) return false;
      const next = change(readFileSync(at, "utf8"));
      if (next === null) return false;
      const temp = join(this.dir, "saving");
      writeFileSync(temp, next);
      const now = statSync(at, { throwIfNoEntry: false });
      if (now?.mtimeMs !== seen.mtimeMs || now.ino !== seen.ino) continue;
      renameSync(temp, at);
      return true;
    }
    return false;
  }

  write(path: string, text: string): void {
    const at = join(this.folder, path);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, text);
  }

  move(from: string, to: string): boolean {
    const [a, b] = [join(this.folder, from), join(this.folder, to)];
    if (!existsSync(a) || existsSync(b)) return false;
    mkdirSync(dirname(b), { recursive: true });
    renameSync(a, b);
    return true;
  }

  delete(path: string): void {
    rmSync(join(this.folder, path), { force: true });
  }
}
