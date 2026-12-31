// Saving a clip: `inbox.capture` on a cloud workspace's API with a capture-only token
// (inbox:write), which can add to the inbox and to collections that take clips, and read only their names, so
// the clipper works without Lydie open and cannot read the workspace's pages. The token comes from
// connecting with OAuth (`connections.ts`), or from a clipper key (Settings → Agents & API,
// `encodeClipperKey`).
import { cutText, LYDIE_VERSION, LYDIE_VERSION_HEADER } from "@lydie/contract";
import type { ClipperConnection, inboxCapture } from "@lydie/contract";
import type { z } from "zod";

import type { Clip } from "./clip/build.ts";

// `auth`: how the token was got, which decides what a refused token tells the person.
export type CaptureTarget = ClipperConnection & { auth?: "oauth" | "key" };

// The part of `fetch` the clipper uses (tests pass their own).
export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export type CaptureInput = z.input<typeof inboxCapture.input>;
export type CaptureOutput = z.output<typeof inboxCapture.output>;

export function validConnection(c: ClipperConnection): boolean {
  if (!c.workspaceId.trim() || !c.token.trim()) return false;
  try {
    return /^https?:$/.test(new URL(c.apiUrl).protocol);
  } catch {
    return false;
  }
}

export function normaliseApiUrl(url: string): string {
  return url.trim().replace(/\/+$/, "").replace(/\/v1$/, "");
}

const TITLE_MAX = 255;

export function captureTitle(clip: Clip): string {
  return cutText(clip.title.trim() || clip.url, TITLE_MAX);
}

// `useInbox`: to the inbox, even when a collection takes this type of clip.
// `pageId`: the new page's id, the same each time one clip is sent.
export type CaptureOptions = { useInbox?: boolean; pageId?: string };

// The capture's input (`inbox.capture`): always a titled page, so the inbox gets a row.
export function captureInput(
  workspaceId: string,
  clip: Clip,
  options: CaptureOptions = {},
): CaptureInput {
  return {
    workspaceId,
    title: captureTitle(clip),
    markdown: clip.markdown.trim() ? clip.markdown : clip.url,
    url: clip.url,
    type: clip.type,
    ...(Object.keys(clip.properties).length ? { properties: clip.properties } : {}),
    ...(clip.attachments?.length ? { attachments: clip.attachments } : {}),
    // Left out otherwise: a server from before `route` refuses a capture that has it.
    ...(options.useInbox ? { route: false } : {}),
    ...(options.pageId ? { id: options.pageId } : {}),
  };
}

export const collectionName = (title: string) => title.trim() || "Untitled";

// The name of the page or collection a clip went to. An older server doesn't say: the inbox.
export function landedIn(output: CaptureOutput): string {
  const title: unknown = output.destination?.title;
  return typeof title === "string" ? collectionName(title) : "Inbox";
}

export class CaptureError extends Error {
  constructor(
    message: string,
    readonly status: number,
    // Connecting again is what helps (the token was refused).
    readonly reconnect = false,
  ) {
    super(message);
  }
}

// What a failed capture tells the person clipping.
function messageFor(status: number, body: unknown, auth: CaptureTarget["auth"]): string {
  // The API's errors are `{ error: { code, message } }`.
  const error = body && typeof body === "object" && "error" in body ? body.error : null;
  const detail =
    error && typeof error === "object" && "message" in error && typeof error.message === "string"
      ? error.message
      : "";
  if (status === 401) {
    return auth === "oauth"
      ? "Lydie signed the clipper out. Connect it again."
      : "The clipper key was not accepted. Paste a new one in the settings.";
  }
  if (status === 403) {
    return auth === "oauth"
      ? "The clipper may not add to this workspace’s inbox. Connect it again."
      : "This key may not add to the inbox. Make a key with “Add to the inbox and clip collections”.";
  }
  if (status === 413) return "The page is too large to save.";
  return detail || `Lydie answered ${status}.`;
}

export async function capture(
  connection: CaptureTarget,
  clip: Clip,
  fetcher: Fetch = (input, init) => fetch(input, init),
  options: CaptureOptions = {},
): Promise<CaptureOutput> {
  const { workspaceId, ...body } = captureInput(connection.workspaceId, clip, options);
  const url = `${normaliseApiUrl(connection.apiUrl)}/v1/workspaces/${encodeURIComponent(workspaceId)}/inbox`;
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${connection.token.trim()}`,
        "Content-Type": "application/json",
        [LYDIE_VERSION_HEADER]: LYDIE_VERSION,
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new CaptureError("Lydie could not be reached. Check your connection.", 0);
  }
  const json: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const reconnect =
      connection.auth === "oauth" && (response.status === 401 || response.status === 403);
    throw new CaptureError(
      messageFor(response.status, json, connection.auth),
      response.status,
      reconnect,
    );
  }
  return json as CaptureOutput;
}
