// The app's end of the web clipper's native messaging (Electron-free, unit-tested): a local socket
// (a named pipe on Windows) that only the relay connects to, and the protocol of
// `@lydie/contract`'s clipper-native.ts on top. Whatever arrives is untrusted: the relay must first
// prove it read `host.conf` (the secret) and name one of our extensions, every request is parsed
// with the contract's schemas, and the only things it can do are list folders, store a clip's file
// and capture to one, and bring one forward. Nothing can be read.
import { timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import type { Server, Socket } from "node:net";
import { dirname } from "node:path";

import {
  CLIPPER_NATIVE_MIN_PROTOCOL,
  CLIPPER_NATIVE_PROTOCOL,
  NativeRequest,
} from "@lydie/contract";
import type {
  FolderDestination,
  NativeCaptured,
  NativeErrorCode,
  NativeHello,
  NativeResponse,
} from "@lydie/contract";
import { z } from "zod";

import { encodeFrame, FrameReader, FrameTooLarge } from "./clipper-frames.ts";
import type { AllowedExtensions } from "./clipper-hosts.ts";
import { allowedCaller } from "./clipper-hosts.ts";

export type ClipperCapture = Extract<
  z.output<typeof NativeRequest>,
  { type: "capture" }
>["capture"];

export type ClipperUpload = { contentType: string; sha256: string; bytes: Uint8Array };

// What the protocol needs from the app.
export type ClipperApp = {
  version: string;
  // The app lock is on: nothing is listed or saved until it is unlocked.
  locked(): boolean;
  folders(): Promise<FolderDestination[]>;
  capture(folderId: string, capture: ClipperCapture): Promise<NativeCaptured>;
  upload(folderId: string, file: ClipperUpload): Promise<void>;
  show(folderId: string): Promise<void>;
};

export class ClipperError extends Error {
  constructor(
    readonly code: NativeErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const LOCKED = "Lydie is locked. Unlock it to save to folders.";

// Answers one message. Never throws: every failure is an error response.
export async function handleMessage(app: ClipperApp, text: string): Promise<NativeResponse | null> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const envelope = z.object({ id: z.number().int().min(0), type: z.string() }).safeParse(raw);
  if (!envelope.success) return null;
  const { id, type } = envelope.data;
  const fail = (code: NativeErrorCode, message: string): NativeResponse => ({
    id,
    ok: false,
    error: { code, message },
  });
  const parsed = NativeRequest.safeParse(raw);
  if (!parsed.success) {
    const known = NativeRequest.options.some((option) => option.shape.type.value === type);
    return known
      ? fail("bad-request", z.prettifyError(parsed.error))
      : fail("unsupported", `Lydie ${app.version} does not know “${type}”. Update Lydie.`);
  }
  const request = parsed.data;
  try {
    switch (request.type) {
      case "hello": {
        if (request.protocol < CLIPPER_NATIVE_MIN_PROTOCOL) {
          return fail("outdated", "Update the Lydie extension to save to folders.");
        }
        const hello: NativeHello = {
          app: "Lydie",
          appVersion: app.version,
          protocol: CLIPPER_NATIVE_PROTOCOL,
          minProtocol: CLIPPER_NATIVE_MIN_PROTOCOL,
        };
        return { id, ok: true, result: hello };
      }
      case "destinations":
        if (app.locked()) return { id, ok: true, result: { locked: true, folders: [] } };
        return { id, ok: true, result: { locked: false, folders: await app.folders() } };
      case "capture":
        if (app.locked()) return fail("locked", LOCKED);
        return { id, ok: true, result: await app.capture(request.folderId, request.capture) };
      case "upload":
        if (app.locked()) return fail("locked", LOCKED);
        await app.upload(request.folderId, {
          contentType: request.contentType,
          sha256: request.sha256,
          bytes: Buffer.from(request.base64, "base64"),
        });
        return { id, ok: true, result: {} };
      case "show":
        await app.show(request.folderId);
        return { id, ok: true, result: {} };
    }
  } catch (error) {
    if (error instanceof ClipperError) return fail(error.code, error.message);
    return fail("failed", error instanceof Error ? error.message : String(error));
  }
}

const Handshake = z.object({
  type: z.literal("relay"),
  secret: z.string(),
  args: z.array(z.string().max(4096)).max(8),
});

const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export type ClipperServerOptions = {
  // A socket path, or a `\\.\pipe\…` name on Windows.
  path: string;
  secret: string;
  allowed: () => AllowedExtensions;
  app: ClipperApp;
  // A relay connected or went away (the app started for the clipper quits when none is left).
  onConnections?: (count: number) => void;
  onError?: (error: unknown) => void;
  // How long a connection may take to send its handshake.
  handshakeMs?: number;
};

export type ClipperServer = {
  readonly path: string;
  connections(): number;
  close(): Promise<void>;
};

export async function startClipperServer(options: ClipperServerOptions): Promise<ClipperServer> {
  const pipe = options.path.startsWith("\\\\.\\pipe\\");
  if (!pipe) {
    mkdirSync(dirname(options.path), { recursive: true, mode: 0o700 });
    // Left behind by a run that did not close it. Only one app runs per profile (single instance).
    rmSync(options.path, { force: true });
  }
  const sockets = new Set<Socket>();
  const changed = () => options.onConnections?.(sockets.size);
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    changed();
    serve(socket, options);
    socket.on("close", () => {
      sockets.delete(socket);
      changed();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.path, () => {
      server.off("error", reject);
      resolve();
    });
  });
  if (!pipe) chmodSync(options.path, 0o600);
  server.on("error", (error) => options.onError?.(error));
  return {
    path: options.path,
    connections: () => sockets.size,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

function serve(socket: Socket, options: ClipperServerOptions) {
  let trusted = false;
  const timer = setTimeout(() => socket.destroy(), options.handshakeMs ?? 5000);
  const send = (response: NativeResponse) => {
    if (socket.destroyed) return;
    try {
      socket.write(encodeFrame(response));
    } catch (error) {
      if (!(error instanceof FrameTooLarge)) throw error;
      socket.write(
        encodeFrame({
          id: response.id,
          ok: false,
          error: { code: "failed", message: "The answer was too large to send." },
        }),
      );
    }
  };
  const reader = new FrameReader((text) => {
    if (!trusted) {
      const handshake = parseJson(text, Handshake);
      if (
        !handshake ||
        !sameSecret(handshake.secret, options.secret) ||
        !allowedCaller(handshake.args, options.allowed())
      ) {
        socket.destroy();
        return;
      }
      trusted = true;
      clearTimeout(timer);
      return;
    }
    void handleMessage(options.app, text).then(
      (response) => {
        if (response) send(response);
      },
      (error: unknown) => options.onError?.(error),
    );
  });
  socket.on("data", (chunk: Buffer) => {
    try {
      reader.push(chunk);
    } catch (error) {
      // Too large, or a message before the handshake that is not one: drop the connection.
      options.onError?.(error);
      socket.destroy();
    }
  });
  socket.on("error", () => socket.destroy());
  socket.on("close", () => clearTimeout(timer));
}

function parseJson<T>(text: string, schema: z.ZodType<T>): T | null {
  try {
    const result = schema.safeParse(JSON.parse(text));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
