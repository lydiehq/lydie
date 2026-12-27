import { afterEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { CLIPPER_NATIVE_PROTOCOL, RELAY_LAUNCH } from "@lydie/contract";
import type { NativeResponse } from "@lydie/contract";

import { encodeFrame, FrameReader } from "./clipper-frames.ts";
import { ClipperError, handleMessage, startClipperServer } from "./clipper-server.ts";
import type { ClipperApp, ClipperServer } from "./clipper-server.ts";
import { formatConf, relayFileName } from "./clipper-setup.ts";

const CHROME_ID = "abcdefghijklmnopabcdefghijklmnop";
const ORIGIN = `chrome-extension://${CHROME_ID}/`;
const allowed = () => ({ chrome: [CHROME_ID], firefox: [] });
const FOLDER = { id: "f1", name: "Notes", path: "~/Notes", open: true };

function fakeApp(overrides: Partial<ClipperApp> = {}): ClipperApp & { captured: unknown[] } {
  const captured: unknown[] = [];
  return {
    captured,
    version: "2.0.0",
    locked: () => false,
    folders: async () => [FOLDER],
    capture: async (folderId, capture) => {
      captured.push({ folderId, capture });
      if (folderId !== "f1") throw new ClipperError("not-found", "No such folder");
      return {
        documentId: "d1",
        inboxId: "i1",
        title: capture.title ?? "",
        inbox: capture.inbox,
        folder: { id: "f1", name: "Notes" },
      };
    },
    upload: async () => {},
    show: async () => {},
    ...overrides,
  };
}

const ask = (app: ClipperApp, message: unknown) => handleMessage(app, JSON.stringify(message));

describe("the protocol", () => {
  test("hello says the app's version and protocols", async () => {
    expect(await ask(fakeApp(), { id: 1, type: "hello", protocol: 1 })).toEqual({
      id: 1,
      ok: true,
      result: { app: "Lydie", appVersion: "2.0.0", protocol: 1, minProtocol: 1 },
    });
  });

  test("an extension older than the app reads is told to update", async () => {
    expect(await ask(fakeApp(), { id: 1, type: "hello", protocol: 0 })).toMatchObject({
      ok: false,
      error: { code: "outdated" },
    });
  });

  test("a message type from a newer extension fails politely", async () => {
    expect(await ask(fakeApp(), { id: 7, type: "read-everything" })).toEqual({
      id: 7,
      ok: false,
      error: {
        code: "unsupported",
        message: "Lydie 2.0.0 does not know “read-everything”. Update Lydie.",
      },
    });
  });

  test("a capture is checked against the contract's schema", async () => {
    const app = fakeApp();
    const empty = await ask(app, {
      id: 2,
      type: "capture",
      folderId: "f1",
      capture: { title: "x", markdown: "   " },
    });
    expect(empty).toMatchObject({ id: 2, ok: false, error: { code: "bad-request" } });
    const huge = await ask(app, {
      id: 3,
      type: "capture",
      folderId: "f1",
      capture: { title: "x", markdown: "x".repeat(200_001) },
    });
    expect(huge).toMatchObject({ ok: false, error: { code: "bad-request" } });
    const javascript = await ask(app, {
      id: 4,
      type: "capture",
      folderId: "f1",
      capture: { title: "x", markdown: "x", url: "javascript:alert(1)" },
    });
    expect(javascript).toMatchObject({ ok: false, error: { code: "bad-request" } });
    expect(app.captured).toEqual([]);
  });

  test("a capture lands in the folder's inbox", async () => {
    const app = fakeApp();
    const response = await ask(app, {
      id: 5,
      type: "capture",
      folderId: "f1",
      capture: { title: "A read", markdown: "Body", url: "https://example.com/a", type: "article" },
    });
    expect(response).toEqual({
      id: 5,
      ok: true,
      result: {
        documentId: "d1",
        inboxId: "i1",
        title: "A read",
        inbox: "Inbox",
        folder: { id: "f1", name: "Notes" },
      },
    });
  });

  test("errors keep their code; anything else is `failed`", async () => {
    const missing = await ask(fakeApp(), {
      id: 6,
      type: "capture",
      folderId: "gone",
      capture: { markdown: "x" },
    });
    expect(missing).toEqual({
      id: 6,
      ok: false,
      error: { code: "not-found", message: "No such folder" },
    });
    const broken = fakeApp({
      folders: async () => {
        throw new Error("disk on fire");
      },
    });
    expect(await ask(broken, { id: 8, type: "destinations" })).toEqual({
      id: 8,
      ok: false,
      error: { code: "failed", message: "disk on fire" },
    });
  });

  test("while the app is locked nothing is listed or saved", async () => {
    const app = fakeApp({ locked: () => true });
    expect(await ask(app, { id: 1, type: "destinations" })).toEqual({
      id: 1,
      ok: true,
      result: { locked: true, folders: [] },
    });
    expect(
      await ask(app, { id: 2, type: "capture", folderId: "f1", capture: { markdown: "x" } }),
    ).toMatchObject({ ok: false, error: { code: "locked" } });
    expect(app.captured).toEqual([]);
  });

  test("what is not a request gets no answer", async () => {
    expect(await handleMessage(fakeApp(), "not json")).toBeNull();
    expect(await handleMessage(fakeApp(), JSON.stringify({ type: "hello" }))).toBeNull();
  });
});

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "lydie-clip-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function socketIn(dir: string): string {
  return process.platform === "win32"
    ? `\\\\.\\pipe\\lydie-clipper-test-${randomBytes(6).toString("hex")}`
    : join(dir, "app.sock");
}

async function serve(app: ClipperApp, options: { handshakeMs?: number } = {}) {
  const dir = tempDir();
  const secret = randomBytes(32).toString("hex");
  const counts: number[] = [];
  const server: ClipperServer = await startClipperServer({
    path: socketIn(dir),
    secret,
    allowed,
    app,
    onConnections: (count) => counts.push(count),
    ...options,
  });
  cleanups.push(() => server.close());
  return { dir, secret, server, counts };
}

// A client speaking frames on a socket, as the relay passes them on.
function client(path: string) {
  const socket: Socket = connect(path);
  const frames: unknown[] = [];
  const waiting: ((frame: unknown) => void)[] = [];
  const reader = new FrameReader((text) => {
    const frame = JSON.parse(text);
    const next = waiting.shift();
    if (next) next(frame);
    else frames.push(frame);
  });
  socket.on("data", (chunk: Buffer) => reader.push(chunk));
  const closed = new Promise<void>((done) => socket.on("close", () => done()));
  cleanups.push(() => void socket.destroy());
  return {
    send: (value: unknown) => socket.write(encodeFrame(value, Number.MAX_SAFE_INTEGER)),
    next: () =>
      frames.length
        ? Promise.resolve(frames.shift())
        : new Promise<unknown>((done) => waiting.push(done)),
    closed,
  };
}

describe("the socket", () => {
  test("only this user may connect", async () => {
    if (process.platform === "win32") return;
    const { server } = await serve(fakeApp());
    expect(statSync(server.path).mode & 0o777).toBe(0o600);
  });

  test("a relay with the secret and one of our extensions is answered", async () => {
    const { server, secret, counts } = await serve(fakeApp());
    const c = client(server.path);
    c.send({ type: "relay", secret, args: [ORIGIN] });
    c.send({ id: 1, type: "destinations" });
    c.send({ id: 2, type: "hello", protocol: CLIPPER_NATIVE_PROTOCOL });
    const answers = [await c.next(), await c.next()] as NativeResponse[];
    expect(answers.map((a) => a.id).sort((a, b) => a - b)).toEqual([1, 2]);
    expect(answers.find((a) => a.id === 1)).toEqual({
      id: 1,
      ok: true,
      result: { locked: false, folders: [FOLDER] },
    });
    expect(counts[0]).toBe(1);
  });

  test("a wrong secret, another extension or no handshake is dropped", async () => {
    const { server, secret } = await serve(fakeApp(), { handshakeMs: 200 });
    const wrongSecret = client(server.path);
    wrongSecret.send({ type: "relay", secret: "0".repeat(64), args: [ORIGIN] });
    await wrongSecret.closed;
    const otherExtension = client(server.path);
    otherExtension.send({ type: "relay", secret, args: [`chrome-extension://${"c".repeat(32)}/`] });
    await otherExtension.closed;
    const silent = client(server.path);
    await silent.closed;
    const straightToRequests = client(server.path);
    straightToRequests.send({ id: 1, type: "destinations" });
    await straightToRequests.closed;
  });

  test("a message larger than the app reads drops the connection", async () => {
    const { server, secret } = await serve(fakeApp());
    const head = Buffer.alloc(4);
    head.writeUInt32LE(64 * 1024 * 1024);
    const raw = connect(server.path);
    cleanups.push(() => void raw.destroy());
    raw.write(encodeFrame({ type: "relay", secret, args: [ORIGIN] }));
    raw.write(head);
    await new Promise<void>((done) => raw.on("close", () => done()));
  });
});

// The relay as browsers run it: built by `bun run build:native` (skipped when it is not there).
const relayBuilt = resolve(
  import.meta.dirname,
  "../../native/build/clipper-host",
  `${process.platform}-${process.arch}`,
  relayFileName(process.platform),
);

describe.skipIf(!existsSync(relayBuilt))("the relay", () => {
  function install(conf: { socket: string; launch?: string[]; cached?: string }) {
    const dir = tempDir();
    const relay = join(dir, "bin", relayFileName(process.platform));
    mkdirSync(join(dir, "bin"));
    copyFileSync(relayBuilt, relay);
    const secret = randomBytes(32).toString("hex");
    writeFileSync(
      join(dir, "bin", "host.conf"),
      formatConf({
        socket: conf.socket,
        secret,
        cached: conf.cached ?? join(dir, "none.json"),
        launch: conf.launch ?? [],
        env: [],
      }),
    );
    return { relay, secret, dir };
  }

  // Starts the relay the way a browser does, and speaks frames on its stdio.
  function run(relay: string) {
    const child: ChildProcess = spawn(relay, [ORIGIN], { stdio: ["pipe", "pipe", "inherit"] });
    cleanups.push(() => void child.kill());
    const frames: unknown[] = [];
    const waiting: ((frame: unknown) => void)[] = [];
    const reader = new FrameReader((text) => {
      const frame = JSON.parse(text);
      const next = waiting.shift();
      if (next) next(frame);
      else frames.push(frame);
    });
    child.stdout!.on("data", (chunk: Buffer) => reader.push(chunk));
    const exited = new Promise<number | null>((done) => child.on("exit", (code) => done(code)));
    return {
      send: (value: unknown) => child.stdin!.write(encodeFrame(value, Number.MAX_SAFE_INTEGER)),
      sendRaw: (json: string) => {
        const head = Buffer.alloc(4);
        head.writeUInt32LE(Buffer.byteLength(json));
        child.stdin!.write(Buffer.concat([head, Buffer.from(json)]));
      },
      next: () =>
        frames.length
          ? Promise.resolve(frames.shift())
          : new Promise<unknown>((done) => waiting.push(done)),
      close: () => child.stdin!.end(),
      exited,
    };
  }

  async function serveWith(secret: string, app: ClipperApp, path: string) {
    const server = await startClipperServer({ path, secret, allowed, app });
    cleanups.push(() => server.close());
    return server;
  }

  test("passes messages both ways, a large capture included", async () => {
    const socketDir = tempDir();
    const socket = socketIn(socketDir);
    const { relay, secret } = install({ socket });
    const app = fakeApp();
    await serveWith(secret, app, socket);
    const host = run(relay);
    host.send({ id: 1, type: "hello", protocol: 1 });
    expect(await host.next()).toMatchObject({ id: 1, ok: true, result: { app: "Lydie" } });
    const markdown = `# Transcript\n\n${'Ünïcode words and "quotes".\n'.repeat(7000)}`;
    host.send({ id: 2, type: "capture", folderId: "f1", capture: { title: "Talk", markdown } });
    expect(await host.next()).toMatchObject({ id: 2, ok: true, result: { documentId: "d1" } });
    expect((app.captured[0] as { capture: { markdown: string } }).capture.markdown).toBe(
      markdown.trim(),
    );
    host.close();
    expect(await host.exited).toBe(0);
  });

  test("the app refuses a relay started for another extension", async () => {
    const socket = socketIn(tempDir());
    const { relay, secret } = install({ socket });
    await serveWith(secret, fakeApp(), socket);
    const child = spawn(relay, [`chrome-extension://${"d".repeat(32)}/`], { stdio: "pipe" });
    cleanups.push(() => void child.kill());
    // The app closes the connection after the handshake; the relay then ends.
    expect(await new Promise((done) => child.on("exit", done))).toBe(0);
  });

  test("without the app: the folders it last listed, and no app when it can't be started", async () => {
    const dir = tempDir();
    const cached = join(dir, "destinations.json");
    writeFileSync(cached, JSON.stringify({ locked: false, folders: [{ ...FOLDER, open: false }] }));
    const { relay } = install({ socket: socketIn(dir), cached });
    const host = run(relay);
    expect(await host.next()).toEqual({
      type: "relay",
      state: "not-running",
      cached: { locked: false, folders: [{ ...FOLDER, open: false }] },
    });
    // Ignored: nothing can answer it.
    host.send({ id: 1, type: "destinations" });
    host.sendRaw(RELAY_LAUNCH);
    expect(await host.next()).toEqual({ type: "relay", state: "no-app" });
    expect(await host.exited).toBe(0);
  });

  test("says at once that the app could not be started when it is gone", async () => {
    const dir = tempDir();
    const { relay } = install({ socket: socketIn(dir), launch: [join(dir, "gone", "lydie")] });
    const host = run(relay);
    expect(await host.next()).toMatchObject({ state: "not-running" });
    host.sendRaw(RELAY_LAUNCH);
    expect(await host.next()).toEqual({ type: "relay", state: "no-app" });
    expect(await host.exited).toBe(0);
  });

  test("does not start an app that was opened meanwhile", async () => {
    if (process.platform === "win32") return;
    const dir = tempDir();
    const socket = socketIn(dir);
    const marker = join(dir, "started");
    const { relay, secret } = install({
      socket,
      launch: ["/bin/sh", "-c", `echo started > '${marker}'`],
    });
    const host = run(relay);
    expect(await host.next()).toMatchObject({ state: "not-running" });
    await serveWith(secret, fakeApp(), socket);
    host.sendRaw(RELAY_LAUNCH);
    expect(await host.next()).toEqual({ type: "relay", state: "starting" });
    host.send({ id: 1, type: "hello", protocol: 1 });
    expect(await host.next()).toMatchObject({ id: 1, ok: true });
    host.close();
    await host.exited;
    expect(existsSync(marker)).toBe(false);
  });

  test("does not talk to a socket in a folder other users can open", async () => {
    if (process.platform === "win32") return;
    const dir = tempDir();
    const socket = socketIn(dir);
    const { relay, secret } = install({ socket });
    await serveWith(secret, fakeApp(), socket);
    chmodSync(dir, 0o755);
    const host = run(relay);
    expect(await host.next()).toMatchObject({ type: "relay", state: "not-running" });
    host.close();
    await host.exited;
  });

  test("starts the app when asked and relays once it listens", async () => {
    if (process.platform === "win32") return;
    const dir = tempDir();
    const socket = socketIn(dir);
    const marker = join(dir, "started");
    const { relay, secret } = install({
      socket,
      launch: ["/bin/sh", "-c", `echo started > '${marker}'`],
    });
    const host = run(relay);
    expect(await host.next()).toMatchObject({ type: "relay", state: "not-running", cached: null });
    host.sendRaw(RELAY_LAUNCH);
    expect(await host.next()).toEqual({ type: "relay", state: "starting" });
    while (!existsSync(marker)) await Bun.sleep(20);
    await serveWith(secret, fakeApp(), socket);
    host.send({ id: 3, type: "destinations" });
    expect(await host.next()).toMatchObject({ id: 3, ok: true });
    host.close();
    await host.exited;
  });
});
