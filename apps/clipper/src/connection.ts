// Where clips go: a hosted workspace's API, its id and a capture-only token (inbox:write). The
// token can add to the inbox and nothing else, so the clipper works without Lydie open and cannot
// read the workspace. Settings → Agents & API shows a clipper key holding all three
// (`encodeClipperKey` in @lydie/contract).
import { cutText, LYDIE_VERSION, LYDIE_VERSION_HEADER } from "@lydie/contract";
import type { ClipperConnection, inboxCapture } from "@lydie/contract";
import type { z } from "zod";

import type { Clip } from "./clip/build.ts";

export type Connection = ClipperConnection;

export type CaptureInput = z.input<typeof inboxCapture.input>;
export type CaptureOutput = z.output<typeof inboxCapture.output>;

export function validConnection(c: Connection): boolean {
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

// The capture's input (`inbox.capture`): always a titled page, so the inbox gets a row.
export function captureInput(workspaceId: string, clip: Clip): CaptureInput {
  return {
    workspaceId,
    title: cutText(clip.title.trim(), 255) || clip.url,
    markdown: clip.markdown.trim() ? clip.markdown : clip.url,
    url: clip.url,
    type: clip.type,
    ...(Object.keys(clip.properties).length ? { properties: clip.properties } : {}),
    ...(clip.attachments?.length ? { attachments: clip.attachments } : {}),
  };
}

export class CaptureError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

// What a failed capture tells the person clipping.
function messageFor(status: number, body: unknown): string {
  // The API's errors are `{ error: { code, message } }`.
  const error = body && typeof body === "object" && "error" in body ? body.error : null;
  const detail =
    error && typeof error === "object" && "message" in error && typeof error.message === "string"
      ? error.message
      : "";
  if (status === 401) return "The clipper key was not accepted. Paste a new one in the settings.";
  if (status === 403)
    return "This key may not add to the inbox. Make a key with “Add to the inbox only”.";
  if (status === 413) return "The page is too large to save.";
  return detail || `Lydie answered ${status}.`;
}

export async function capture(
  connection: Connection,
  clip: Clip,
  fetcher: typeof fetch = fetch,
): Promise<CaptureOutput> {
  const { workspaceId, ...body } = captureInput(connection.workspaceId, clip);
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
  if (!response.ok) throw new CaptureError(messageFor(response.status, json), response.status);
  return json as CaptureOutput;
}
