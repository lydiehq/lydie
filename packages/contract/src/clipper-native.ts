// The web clipper's line to the desktop app (native messaging), so clips can go to folders on this
// computer. The browser starts the app's relay (`lydie-clipper-host`), which passes JSON messages
// to the running app; these are their shapes. Both sides import this file, so a change here is a
// change of `CLIPPER_NATIVE_PROTOCOL`.
import { z } from "zod";

import { CaptureAttachment, inboxCapture } from "./operations/inbox.ts";

// The native messaging host's name: lowercase letters, digits, "_" and ".", as browsers require.
export const CLIPPER_NATIVE_HOST = "co.lydie.clipper";

// Raised when a message changes shape. The app answers clients from `CLIPPER_NATIVE_MIN_PROTOCOL`
// up to its own; a client newer than the app is told the app is outdated, and the other way round.
export const CLIPPER_NATIVE_PROTOCOL = 1;
export const CLIPPER_NATIVE_MIN_PROTOCOL = 1;

// The extensions that may start the host. A browser checks the manifest's list; the app checks the
// caller again. Chrome Web Store ids are 32 letters a–p; Firefox add-on ids are set by the add-on.
export const CLIPPER_EXTENSION_IDS: { chrome: readonly string[]; firefox: readonly string[] } = {
  // The id that `key` in the extension's manifest gives every build that is not from a store.
  chrome: ["bldgkknmjdjdhkaopojlijfmohlipjio"],
  firefox: ["clipper@lydie.co"],
};

export const FolderDestination = z.object({
  // Opaque: the app knows which folder it names, and only folders it has opened can be named.
  id: z.string().min(1).max(128),
  name: z.string(),
  // Shortened for showing (the home folder as "~").
  path: z.string(),
  // A window shows it now.
  open: z.boolean(),
});
export type FolderDestination = z.infer<typeof FolderDestination>;

// The capture without its workspace: the folder decides that. Built from the shape because the
// input's own refinements forbid `omit`; the operation checks them again when it runs.
export const NativeCapture = z
  .object(inboxCapture.input.shape)
  .omit({ workspaceId: true, time: true });
export type NativeCapture = z.input<typeof NativeCapture>;

// The largest file `upload` carries (a clip's image), before base64.
export const CLIPPER_NATIVE_MAX_FILE = 15 * 1024 * 1024;

const requestId = z.number().int().min(0);

export const NativeRequest = z.discriminatedUnion("type", [
  z.object({
    id: requestId,
    type: z.literal("hello"),
    protocol: z.number().int().min(0),
    client: z.string().max(100).optional(),
  }),
  z.object({ id: requestId, type: z.literal("destinations") }),
  z.object({
    id: requestId,
    type: z.literal("capture"),
    folderId: FolderDestination.shape.id,
    capture: NativeCapture,
  }),
  // A file's bytes, stored in the folder ahead of the capture that names it in `attachments`.
  z.object({
    id: requestId,
    type: z.literal("upload"),
    folderId: FolderDestination.shape.id,
    contentType: CaptureAttachment.shape.contentType,
    sha256: CaptureAttachment.shape.sha256,
    base64: z.string().max(Math.ceil(CLIPPER_NATIVE_MAX_FILE / 3) * 4),
  }),
  // Brings the folder's window forward, opening one.
  z.object({ id: requestId, type: z.literal("show"), folderId: FolderDestination.shape.id }),
]);
export type NativeRequest = z.input<typeof NativeRequest>;
export type NativeRequestType = NativeRequest["type"];

export const NATIVE_ERROR_CODES = [
  "bad-request",
  "unsupported",
  "outdated",
  "locked",
  "not-found",
  "failed",
] as const;
export type NativeErrorCode = (typeof NATIVE_ERROR_CODES)[number];

export type NativeHello = {
  app: string;
  appVersion: string;
  protocol: number;
  minProtocol: number;
};
export type NativeDestinations = { locked: boolean; folders: FolderDestination[] };
export type NativeCaptured = {
  documentId: string;
  inboxId: string;
  title: string;
  // The name of where it landed: the inbox, or the collection that takes this type of clip.
  inbox: string;
  folder: { id: string; name: string };
};

export type NativeResults = {
  hello: NativeHello;
  destinations: NativeDestinations;
  capture: NativeCaptured;
  upload: Record<string, never>;
  show: Record<string, never>;
};

export type NativeResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: { code: NativeErrorCode; message: string } };

// Sent by the relay itself, without an id: the app is not running (with the folders it last
// listed, when it wrote them), is being started, or could not be started.
export type RelayState =
  | { type: "relay"; state: "not-running"; cached: NativeDestinations | null }
  | { type: "relay"; state: "starting" }
  | { type: "relay"; state: "no-app" };

// What the extension sends to have the relay start the app when it is not running. Sent as exactly
// this JSON: the relay compares bytes, it does not parse.
export const RELAY_LAUNCH = '{"type":"launch"}';
