// Folders on this computer, through the desktop app (LYD-538). The browser starts the app's relay
// (native messaging host `co.lydie.clipper`) when we connect, and the relay passes messages to the
// running app (protocol: `@lydie/contract`'s clipper-native.ts). When Lydie is not running, the
// relay says so with the folders it listed last, and starts it in the background when a clip is
// saved to one. Nothing here reads notes: the app can only list folders, store a clip's images and
// add to an inbox.
import {
  CLIPPER_NATIVE_HOST,
  CLIPPER_NATIVE_MIN_PROTOCOL,
  CLIPPER_NATIVE_PROTOCOL,
} from "@lydie/contract";
import type {
  FolderDestination,
  NativeCapture,
  NativeCaptured,
  NativeDestinations,
  NativeErrorCode,
  NativeHello,
  NativeRequest,
  NativeResponse,
  NativeResults,
  RelayState,
} from "@lydie/contract";

import type { Clip } from "../clip/build.ts";
import { captureTitle } from "../connection.ts";
import { UploadsRefused } from "../images.ts";
import type { ImageStore } from "../images.ts";

export type { FolderDestination, NativeCaptured };

export type NativeStatus =
  // `running: false`: the folders Lydie listed last; saving starts it in the background.
  | { kind: "ready"; running: boolean; folders: FolderDestination[] }
  | { kind: "locked" }
  // Lydie is not installed (its relay is not registered with this browser).
  | { kind: "no-app" }
  | { kind: "no-permission" }
  // `app`: Lydie is older than this extension reads; `extension`: the other way round.
  | { kind: "outdated"; which: "app" | "extension" }
  | { kind: "error"; message: string };

type ErrorCode = NativeErrorCode | "no-app" | "timeout" | "disconnected" | "outdated-app";

export class NativeError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

// What `chrome.runtime.Port` offers, so tests can stand in for the browser.
export type NativePort = {
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: { addListener(listener: (message: unknown) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
};

export type NativeEnvironment = {
  // Null when the browser has no native messaging (or it is not granted).
  connect(): NativePort | null;
  // Why the port closed (`chrome.runtime.lastError`, read in onDisconnect).
  lastError(): string | undefined;
  hasPermission(): Promise<boolean>;
  timeouts?: Partial<Timeouts>;
};

type Timeouts = { status: number; start: number; capture: number; request: number };

const TIMEOUTS: Timeouts = {
  // The relay answers at once, a running app within a moment.
  status: 4000,
  // Starting Lydie in the background.
  start: 25_000,
  // Opening and indexing a folder that no window has open, then writing the page.
  capture: 60_000,
  request: 10_000,
};

const PERMISSION = "nativeMessaging";

function chromeEnvironment(): NativeEnvironment {
  return {
    connect: () =>
      typeof chrome !== "undefined" && chrome.runtime?.connectNative
        ? (chrome.runtime.connectNative(CLIPPER_NATIVE_HOST) as NativePort)
        : null,
    lastError: () => chrome.runtime.lastError?.message,
    hasPermission: async () => {
      if (typeof chrome === "undefined" || !chrome.permissions) return false;
      return chrome.permissions.contains({ permissions: [PERMISSION] });
    },
  };
}

// The browser's words for a host that is not registered, or not for this extension.
const missingHost = (message: string | undefined) =>
  !!message && /not found|forbidden/i.test(message);

// A request before it gets its id (Omit on each member: on the union it would drop the fields).
type Message = NativeRequest extends infer R
  ? R extends NativeRequest
    ? Omit<R, "id">
    : never
  : never;

const HELLO = { type: "hello", protocol: CLIPPER_NATIVE_PROTOCOL, client: "web-clipper" } as const;

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

// One connection to the relay, opened on first use and again after it closes.
export class NativeClient {
  private port: NativePort | null = null;
  // What the relay said: the app answers, or it is not running (and the folders it last listed).
  private app: "unknown" | "running" | "not-running" = "unknown";
  private cached: NativeDestinations | null = null;
  private hello: Promise<NativeHello> | null = null;
  private opening: Promise<"running" | "not-running"> | null = null;
  private lastClose: Error | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly relayListeners = new Set<(state: RelayState | null) => void>();
  private readonly timeouts: Timeouts;

  constructor(private readonly env: NativeEnvironment = chromeEnvironment()) {
    this.timeouts = { ...TIMEOUTS, ...env.timeouts };
  }

  // Never throws; at most `timeouts.status` when the app is slow to answer.
  async status(): Promise<NativeStatus> {
    try {
      if (!(await this.env.hasPermission())) return { kind: "no-permission" };
      if ((await this.open()) === "not-running") {
        if (this.cached?.locked) return { kind: "locked" };
        return { kind: "ready", running: false, folders: this.cached?.folders ?? [] };
      }
      await this.checkedHello();
      const destinations = await this.request({ type: "destinations" }, this.timeouts.status);
      if (destinations.locked) return { kind: "locked" };
      return { kind: "ready", running: true, folders: destinations.folders };
    } catch (error) {
      return statusOf(error);
    }
  }

  // Saves to a folder's inbox, starting Lydie in the background first when it is not running.
  async capture(folderId: string, capture: NativeCapture): Promise<NativeCaptured> {
    await this.running();
    return this.request({ type: "capture", folderId, capture }, this.timeouts.capture);
  }

  // Starts Lydie in the background when it is not running, and waits until it answers.
  ready(): Promise<void> {
    return this.running();
  }

  // Stores a file's bytes in the folder, for a capture's `attachments` to name.
  async upload(
    folderId: string,
    file: { contentType: string; sha256: string; bytes: Uint8Array },
  ): Promise<void> {
    await this.running();
    await this.request(
      {
        type: "upload",
        folderId,
        contentType: file.contentType,
        sha256: file.sha256,
        base64: toBase64(file.bytes),
      },
      this.timeouts.request,
    );
  }

  // Brings the folder's window forward in Lydie, opening it.
  async show(folderId: string): Promise<void> {
    await this.running();
    await this.request({ type: "show", folderId }, this.timeouts.request);
  }

  close(): void {
    const port = this.port;
    this.closed(new NativeError("disconnected", "Closed"));
    port?.disconnect();
  }

  // Connects, and resolves with what came first: the app's answer to hello, or the relay saying
  // there is no app.
  private open(): Promise<"running" | "not-running"> {
    if (this.app !== "unknown") return Promise.resolve(this.app);
    if (this.opening) return this.opening;
    const port = this.env.connect();
    if (!port) return Promise.reject(new NativeError("no-app", "No native messaging"));
    this.port = port;
    port.onMessage.addListener((message) => this.received(message));
    port.onDisconnect.addListener(() => {
      if (this.port !== port) return;
      const reason = this.env.lastError();
      this.closed(
        missingHost(reason)
          ? new NativeError("no-app", "Lydie is not installed")
          : new NativeError("disconnected", reason ?? "Lydie closed the connection"),
      );
    });
    const hello = this.send<NativeHello>(HELLO, this.timeouts.status);
    this.hello = hello;
    const opening = new Promise<"running" | "not-running">((resolve, reject) => {
      const finish = (settle: () => void) => {
        clearTimeout(timer);
        this.relayListeners.delete(onRelay);
        if (this.opening === opening) this.opening = null;
        settle();
      };
      const timer = setTimeout(
        () => finish(() => reject(new NativeError("timeout", "Lydie did not answer"))),
        this.timeouts.status,
      );
      const onRelay = (state: RelayState | null) => {
        if (state === null) finish(() => reject(this.lastClose!));
        else if (state.state === "not-running") finish(() => resolve("not-running"));
      };
      this.relayListeners.add(onRelay);
      hello.then(
        () => finish(() => resolve("running")),
        (error: Error) => {
          // The relay dropped it for want of an app: its own message settles this.
          if (this.app !== "not-running") finish(() => reject(error));
        },
      );
    });
    this.opening = opening;
    return opening;
  }

  private async checkedHello(): Promise<NativeHello> {
    this.hello ??= this.send<NativeHello>(HELLO, this.timeouts.request);
    const hello = await this.hello;
    if (hello.protocol < CLIPPER_NATIVE_MIN_PROTOCOL) {
      throw new NativeError("outdated-app", "Update Lydie to save to folders.");
    }
    return hello;
  }

  // Makes sure the app is there to answer, asking the relay to start it when it is not.
  private async running(): Promise<void> {
    if ((await this.open()) === "not-running") {
      const port = this.port!;
      let onRelay: (state: RelayState | null) => void = () => {};
      const failed = new Promise<never>((_, reject) => {
        onRelay = (state) => {
          if (state === null) reject(this.lastClose!);
          else if (state.state === "no-app") {
            reject(
              new NativeError("no-app", "Lydie could not be started. Open it, then try again."),
            );
          }
        };
        this.relayListeners.add(onRelay);
      });
      failed.catch(() => {});
      // The relay compares bytes: this serialises to exactly RELAY_LAUNCH.
      port.postMessage({ type: "launch" });
      // Waits in the relay until the app listens; its answer is the sign the app is there.
      const hello = this.send<NativeHello>(HELLO, this.timeouts.start);
      this.hello = hello;
      try {
        await Promise.race([hello, failed]);
      } catch (error) {
        if (error instanceof NativeError && error.code === "timeout") {
          throw new NativeError("timeout", "Lydie took too long to start.");
        }
        throw error;
      } finally {
        this.relayListeners.delete(onRelay);
      }
      this.app = "running";
    }
    await this.checkedHello();
  }

  private request<T extends Exclude<keyof NativeResults, "hello">>(
    message: Extract<Message, { type: T }>,
    timeout: number,
  ): Promise<NativeResults[T]> {
    return this.send<NativeResults[T]>(message, timeout);
  }

  private send<T>(message: Message, timeout: number): Promise<T> {
    const port = this.port;
    if (!port) return Promise.reject(this.lastClose ?? new NativeError("disconnected", "Closed"));
    const id = this.nextId++;
    const promise = new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new NativeError("timeout", "Lydie did not answer in time."));
      }, timeout);
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
    });
    // Some callers only race it.
    promise.catch(() => {});
    port.postMessage({ ...message, id });
    return promise;
  }

  private received(message: unknown) {
    if (!message || typeof message !== "object") return;
    const data = message as { type?: unknown; id?: unknown };
    if (data.type === "relay") {
      const state = message as RelayState;
      if (state.state === "not-running") {
        this.app = "not-running";
        this.cached = state.cached;
        // The relay dropped what was sent before it said so.
        this.rejectPending(new NativeError("disconnected", "Lydie is not running"));
      }
      for (const listener of [...this.relayListeners]) listener(state);
      return;
    }
    if (typeof data.id !== "number") return;
    const pending = this.pending.get(data.id);
    if (!pending) return;
    this.pending.delete(data.id);
    clearTimeout(pending.timer);
    const response = message as NativeResponse;
    if (response.ok) pending.resolve(response.result);
    else pending.reject(new NativeError(response.error.code, response.error.message));
  }

  private rejectPending(error: Error) {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
  }

  private closed(error: Error) {
    this.port = null;
    this.app = "unknown";
    this.hello = null;
    this.opening = null;
    this.lastClose = error;
    this.rejectPending(error);
    for (const listener of [...this.relayListeners]) listener(null);
  }
}

function statusOf(error: unknown): NativeStatus {
  if (error instanceof NativeError) {
    if (error.code === "no-app") return { kind: "no-app" };
    if (error.code === "locked") return { kind: "locked" };
    // The app's "outdated" is about this extension; ours is about the app.
    if (error.code === "outdated") return { kind: "outdated", which: "extension" };
    if (error.code === "outdated-app") return { kind: "outdated", which: "app" };
  }
  return { kind: "error", message: error instanceof Error ? error.message : String(error) };
}

// The capture's input for a folder (`inbox.capture` without the workspace): always a titled page,
// so the inbox gets a row.
export function nativeCapture(clip: Clip, pageId?: string): NativeCapture {
  return {
    ...(pageId ? { id: pageId } : {}),
    title: captureTitle(clip),
    markdown: clip.markdown.trim() ? clip.markdown : clip.url,
    url: clip.url,
    type: clip.type,
    ...(Object.keys(clip.properties).length ? { properties: clip.properties } : {}),
    ...(clip.attachments?.length ? { attachments: clip.attachments } : {}),
  };
}

function toBase64(bytes: Uint8Array): string {
  let text = "";
  // In slices: spreading a whole image into fromCharCode overflows the stack.
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
}

// A folder's store for `copyImagesTo`. An app that doesn't know `upload` keeps every image linked.
export function folderImageStore(
  folderId: string,
  client: NativeClient = nativeClient(),
): ImageStore {
  return async ({ bytes, contentType, sha256 }, signal) => {
    signal.throwIfAborted();
    try {
      await client.upload(folderId, { contentType, sha256, bytes });
      return true;
    } catch (error) {
      if (error instanceof NativeError && error.code === "unsupported") throw new UploadsRefused();
      return false;
    }
  };
}

// Asks for native messaging. Call it straight from a click: the browser's prompt needs one.
export async function requestNativePermission(): Promise<boolean> {
  if (typeof chrome === "undefined" || !chrome.permissions) return false;
  try {
    return await chrome.permissions.request({ permissions: [PERMISSION] });
  } catch {
    return false;
  }
}

let shared: NativeClient | null = null;
// This context's one connection (the popup, the settings page and the worker each have their own);
// the browser closes it, and the relay, with the context.
export function nativeClient(): NativeClient {
  shared ??= new NativeClient();
  return shared;
}

export const nativeStatus = () => nativeClient().status();
