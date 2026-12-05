// A stand-in for Lydie's relay and app, started by Chromium as the native messaging host in
// native.e2e.ts. It reads `mode.json` beside it ("running" or "stopped") and appends every message
// it gets to `messages.jsonl`, so the test sees what the extension sent.
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = import.meta.dir;
const mode = JSON.parse(readFileSync(join(dir, "mode.json"), "utf8")) as {
  app: "running" | "stopped";
};
const log = (value: unknown) =>
  appendFileSync(join(dir, "messages.jsonl"), `${JSON.stringify(value)}\n`);
log({ args: process.argv.slice(2) });

const NOTES = { id: "f1", name: "Notes", path: "~/Notes", open: true };
const WORK = { id: "f2", name: "Work", path: "~/Work", open: false };

function send(value: unknown) {
  const body = Buffer.from(JSON.stringify(value));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([head, body]));
}

let running = mode.app === "running";
if (!running) {
  send({
    type: "relay",
    state: "not-running",
    cached: { locked: false, folders: [{ ...NOTES, open: false }] },
  });
}

function answer(message: {
  id: number;
  type: string;
  folderId?: string;
  capture?: { title?: string };
}) {
  const reply = (result: unknown) => send({ id: message.id, ok: true, result });
  switch (message.type) {
    case "hello":
      return reply({ app: "Lydie", appVersion: "2.1.0", protocol: 1, minProtocol: 1 });
    case "destinations":
      return reply({ locked: false, folders: [NOTES, WORK] });
    case "capture":
      return reply({
        documentId: "d1",
        inboxId: "i1",
        title: message.capture?.title ?? "",
        inbox: "Inbox",
        folder:
          message.folderId === "f2" ? { id: "f2", name: "Work" } : { id: "f1", name: "Notes" },
      });
    case "upload":
    case "show":
      return reply({});
    default:
      return send({ id: message.id, ok: false, error: { code: "unsupported", message: "?" } });
  }
}

let buffered = Buffer.alloc(0);
for await (const chunk of Bun.stdin.stream()) {
  buffered = Buffer.concat([buffered, Buffer.from(chunk)]);
  while (buffered.length >= 4) {
    const length = buffered.readUInt32LE(0);
    if (buffered.length < 4 + length) break;
    const text = buffered.subarray(4, 4 + length).toString("utf8");
    buffered = buffered.subarray(4 + length);
    const message = JSON.parse(text);
    log(message);
    if (!running) {
      // The relay only listens for its launch message while there is no app.
      if (text === '{"type":"launch"}') {
        send({ type: "relay", state: "starting" });
        running = true;
      }
      continue;
    }
    answer(message);
  }
}
