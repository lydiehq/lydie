// `packages/plume-yjs`'s own suite for the collab host, on the engine as Kotlin calls it: the module the suite takes the host
// from gives this one, which asks a JVM (`main` in SharedSuiteTest.kt). That test runs this file.
import { afterAll, mock } from "bun:test";
import { closeSync, mkdtempSync, openSync, readSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const command = JSON.parse(process.env.PLUME_HOST!) as string[];

// Pipes with names, since the suite calls the host as a function, and only a file can be waited for.
const folder = mkdtempSync(join(tmpdir(), "plume-suite-"));
const [asks, answers] = ["asks", "answers"].map((name) => join(folder, name)) as [string, string];
Bun.spawnSync(["mkfifo", asks, answers]);
const jvm = Bun.spawn(["sh", "-c", `exec "$@" <'${asks}' >'${answers}'`, "sh", ...command], {
  stderr: "inherit",
});
const [out, into] = [openSync(asks, "w"), openSync(answers, "r")];
afterAll(() => {
  closeSync(out);
  closeSync(into);
  jvm.kill();
  rmSync(folder, { recursive: true });
});

const piece = Buffer.alloc(1 << 16);
let rest = Buffer.alloc(0);
function line(): string {
  const parts = [rest];
  for (let part = rest; !part.includes(10);) {
    const count = readSync(into, piece);
    if (count === 0) throw new Error("The JVM has ended");
    part = Buffer.from(piece.subarray(0, count));
    parts.push(part);
  }
  const all = Buffer.concat(parts);
  const end = all.indexOf(10);
  rest = all.subarray(end + 1);
  return all.toString("utf8", 0, end);
}

function call(method: string, args: unknown[]): string {
  const sent = Buffer.from(
    `${JSON.stringify({ method, arguments: args.map((arg) => arg ?? null), now: Date.now() })}\n`,
  );
  for (let at = 0; at < sent.length;) at += writeSync(out, sent, at);
  const { answer, error } = JSON.parse(line()) as { answer?: string; error?: string };
  if (error !== undefined) throw new Error(error);
  return answer!;
}

type Listener = (id: number, base64: string) => void;
function createCollabHost() {
  const host: { [name: string]: unknown } = { onUpdate: null as Listener | null };
  for (const method of ["open", "openYjs", "checkYjs"])
    host[method] = (json: string) => call(method, [json]);
  for (const method of ["state", "stateVector", "document", "copy", "quote", "changes"])
    host[method] = (...args: unknown[]) => call(method, args);
  for (const method of [
    ...["applyUpdate", "applyUpdates", "applyAwareness", "setFocused", "tick", "dispatch"],
    ...["snapshot", "decorate", "more", "find", "transact", "remote", "close"],
  ])
    host[method] = (id: number, ...args: unknown[]) => {
      const answer = call(method, [id, ...args]);
      const { yjs = [] } = JSON.parse(answer) as { yjs?: string[] };
      for (const update of yjs) (host.onUpdate as Listener | null)?.(id, update);
      return answer;
    };
  return host;
}

void mock.module("../../../../packages/plume-yjs/src/host", () => ({ createCollabHost }));
const { hostSuite } = await import("../../../../packages/plume-yjs/test/host-suite");
const { STANDARD } = await import("../../../../packages/plume-yjs/test/standard");
hostSuite(STANDARD);
