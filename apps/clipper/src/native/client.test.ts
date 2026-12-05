import { describe, expect, test } from "bun:test";

import { RELAY_LAUNCH } from "@lydie/contract";
import type { FolderDestination } from "@lydie/contract";

import type { Clip } from "../clip/build.ts";
import { UploadsRefused } from "../images.ts";
import { folderImageStore, nativeCapture, NativeClient } from "./client.ts";
import type { NativePort } from "./client.ts";

const NOTES: FolderDestination = { id: "f1", name: "Notes", path: "~/Notes", open: true };

type Mode = {
  // The app answers (or starts when asked), or the host is not registered.
  app: "running" | "stopped" | "missing";
  startable?: boolean;
  protocol?: number;
  locked?: boolean;
  // Answers nothing at all.
  silent?: boolean;
  // An app from before `upload`.
  noUpload?: boolean;
};

// The relay and the app as the extension sees them through its port.
function fakeHost(mode: Mode) {
  let app = mode.app;
  const sent: unknown[] = [];
  const captured: unknown[] = [];
  const uploaded: unknown[] = [];
  let connects = 0;
  let lastError: string | undefined;
  const connect = (): NativePort => {
    connects++;
    const messageListeners: ((m: unknown) => void)[] = [];
    const disconnectListeners: (() => void)[] = [];
    const emit = (m: unknown) => queueMicrotask(() => messageListeners.forEach((l) => l(m)));
    const disconnect = (error?: string) =>
      queueMicrotask(() => {
        lastError = error;
        disconnectListeners.forEach((l) => l());
      });
    if (app === "missing") disconnect("Specified native messaging host not found.");
    else if (app === "stopped") {
      emit({
        type: "relay",
        state: "not-running",
        cached: { locked: mode.locked ?? false, folders: [{ ...NOTES, open: false }] },
      });
    }
    return {
      postMessage(message) {
        // As the browser sends it: JSON.
        const json = JSON.stringify(message);
        sent.push(JSON.parse(json));
        if (mode.silent) return;
        if (app === "stopped") {
          if (json !== RELAY_LAUNCH) return;
          if (!mode.startable) return emit({ type: "relay", state: "no-app" });
          emit({ type: "relay", state: "starting" });
          app = "running";
          return;
        }
        const request = message as {
          id: number;
          type: string;
          folderId?: string;
          capture?: unknown;
        };
        const reply = (result: unknown) => emit({ id: request.id, ok: true, result });
        if (request.type === "hello") {
          reply({
            app: "Lydie",
            appVersion: "2.1.0",
            protocol: mode.protocol ?? 1,
            minProtocol: 1,
          });
        } else if (request.type === "destinations") {
          reply(mode.locked ? { locked: true, folders: [] } : { locked: false, folders: [NOTES] });
        } else if (request.type === "capture") {
          captured.push(request);
          if (request.folderId !== "f1") {
            emit({ id: request.id, ok: false, error: { code: "not-found", message: "Gone" } });
          } else {
            reply({
              documentId: "d1",
              inboxId: "i1",
              title: "T",
              inbox: "Inbox",
              folder: { id: "f1", name: "Notes" },
            });
          }
        } else if (request.type === "upload" && !mode.noUpload) {
          uploaded.push(request);
          reply({});
        } else {
          emit({ id: request.id, ok: false, error: { code: "unsupported", message: "?" } });
        }
      },
      disconnect: () => {},
      onMessage: { addListener: (l) => void messageListeners.push(l) },
      onDisconnect: { addListener: (l) => void disconnectListeners.push(l) },
    };
  };
  const client = new NativeClient({
    connect,
    lastError: () => lastError,
    hasPermission: async () => true,
    timeouts: { status: 50, start: 200, capture: 200, request: 100 },
  });
  return { client, sent, captured, uploaded, connects: () => connects };
}

const CAPTURE = { title: "A read", markdown: "Body", url: "https://example.com/" };

describe("the folders Lydie offers", () => {
  test("a running app lists its folders", async () => {
    const { client } = fakeHost({ app: "running" });
    expect(await client.status()).toEqual({ kind: "ready", running: true, folders: [NOTES] });
  });

  test("without the app running: the folders it listed last", async () => {
    const { client, sent } = fakeHost({ app: "stopped" });
    expect(await client.status()).toEqual({
      kind: "ready",
      running: false,
      folders: [{ ...NOTES, open: false }],
    });
    // It never asked the relay to start Lydie just to show the popup.
    expect(sent.some((m) => (m as { type: string }).type === "launch")).toBe(false);
  });

  test("Lydie not installed", async () => {
    const { client } = fakeHost({ app: "missing" });
    expect(await client.status()).toEqual({ kind: "no-app" });
  });

  test("locked, running or not", async () => {
    expect(await fakeHost({ app: "running", locked: true }).client.status()).toEqual({
      kind: "locked",
    });
    expect(await fakeHost({ app: "stopped", locked: true }).client.status()).toEqual({
      kind: "locked",
    });
  });

  test("an app that does not answer is an error after a moment, not a hang", async () => {
    const { client } = fakeHost({ app: "running", silent: true });
    expect(await client.status()).toMatchObject({ kind: "error" });
  });

  test("without the permission nothing is started", async () => {
    let connected = false;
    const client = new NativeClient({
      connect: () => {
        connected = true;
        return null;
      },
      lastError: () => undefined,
      hasPermission: async () => false,
    });
    expect(await client.status()).toEqual({ kind: "no-permission" });
    expect(connected).toBe(false);
  });
});

describe("saving", () => {
  test("to a running app", async () => {
    const { client, captured } = fakeHost({ app: "running" });
    await client.status();
    const saved = await client.capture("f1", CAPTURE);
    expect(saved.folder.name).toBe("Notes");
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({ type: "capture", folderId: "f1", capture: CAPTURE });
  });

  test("starts Lydie in the background first when it is not running", async () => {
    const { client, sent } = fakeHost({ app: "stopped", startable: true });
    expect((await client.status()).kind).toBe("ready");
    const saved = await client.capture("f1", CAPTURE);
    expect(saved.documentId).toBe("d1");
    const types = sent.map((m) => (m as { type: string }).type);
    // Hello is dropped by the relay without an app; launch; hello again; then the clip.
    expect(types).toEqual(["hello", "launch", "hello", "capture"]);
    expect(JSON.stringify(sent[1])).toBe(RELAY_LAUNCH);
  });

  test("says so when Lydie can't be started", async () => {
    const { client } = fakeHost({ app: "stopped", startable: false });
    await expect(client.capture("f1", CAPTURE)).rejects.toThrow(
      "Lydie could not be started. Open it, then try again.",
    );
  });

  test("the app's errors reach the popup in its words", async () => {
    const { client } = fakeHost({ app: "running" });
    await expect(client.capture("gone", CAPTURE)).rejects.toThrow("Gone");
  });

  test("an app older than this extension reads", async () => {
    const { client } = fakeHost({ app: "running", protocol: 0 });
    expect(await client.status()).toEqual({ kind: "outdated", which: "app" });
  });

  test("a closed connection is opened again on the next call", async () => {
    const { client, connects } = fakeHost({ app: "running" });
    await client.status();
    client.close();
    expect((await client.status()).kind).toBe("ready");
    expect(connects()).toBe(2);
  });
});

describe("a clip's images", () => {
  const image = {
    bytes: new Uint8Array([0xff, 0xd8, 0xff, 1]),
    contentType: "image/jpeg",
    size: 4,
    sha256: "a".repeat(64),
  };
  const signal = new AbortController().signal;

  test("go to the folder in base64, one message each", async () => {
    const { client, uploaded } = fakeHost({ app: "running" });
    expect(await folderImageStore("f1", client)(image, signal)).toBe(true);
    expect(uploaded).toEqual([
      {
        id: expect.any(Number),
        type: "upload",
        folderId: "f1",
        contentType: "image/jpeg",
        sha256: "a".repeat(64),
        base64: "/9j/AQ==",
      },
    ]);
  });

  test("an app without uploads keeps them all linked", async () => {
    const { client } = fakeHost({ app: "running", noUpload: true });
    await expect(folderImageStore("f1", client)(image, signal)).rejects.toBeInstanceOf(
      UploadsRefused,
    );
  });
});

test("a clip becomes the capture's input", () => {
  const clip: Clip = {
    type: "article",
    title: "  ",
    url: "https://example.com/a",
    markdown: "",
    properties: { Site: "Example" },
  };
  expect(nativeCapture(clip)).toEqual({
    title: "https://example.com/a",
    markdown: "https://example.com/a",
    url: "https://example.com/a",
    type: "article",
    properties: { Site: "Example" },
  });
});
