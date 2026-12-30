// The OAuth consent step of the hosted MCP server: an app (Claude, Cursor, …) asks to act for the
// signed-in person in one of their workspaces. The server keeps the pending request; this page
// shows it and sends the decision, then follows the redirect back to the app.

import { CLIPPER_EXTENSION_IDS } from "@lydie/contract";
import type { HostedWorkspaceSummary } from "@lydie/plugin-api/hosted";
import type { ApiCaller, ApiOperations } from "@lydie/sdk";

export type ConsentRequest = ApiOperations["oauth.getRequest"]["output"];
export type Decision = Omit<ApiOperations["oauth.decide"]["input"], "id">;
// The hosted operations; rejects with the API error (`status` on it).
export type ConsentApi = Pick<ApiCaller, "call">;

export type LoadResult =
  | { status: "ok"; request: ConsentRequest }
  | { status: "gone" }
  | { status: "error"; message: string };

export async function loadRequest(api: ConsentApi, id: string): Promise<LoadResult> {
  try {
    return { status: "ok", request: await api.call("oauth.getRequest", { id }) };
  } catch (error) {
    const e = error as { status?: number; message?: string };
    if (e.status === 404 || e.status === 410) return { status: "gone" };
    return { status: "error", message: e.message ?? String(error) };
  }
}

export async function decide(api: ConsentApi, id: string, decision: Decision): Promise<string> {
  return (await api.call("oauth.decide", { id, ...decision })).redirectTo;
}

const SCOPES: Record<string, string> = {
  "docs:read": "Read the pages you can see",
  "docs:write": "Create, change and delete pages for you",
  "inbox:write":
    "Add to your inbox and to collections set to take clips, and see those collections' names",
  mcp: "Use Lydie's tools for agents",
  "mcp:tools": "Use Lydie's tools for agents",
  profile: "See your name",
  email: "See your email address",
  openid: "Know who you are",
  offline_access: "Stay connected until you remove it",
};

// A scope in plain words (unknown ones as they are).
export function describeScope(scope: string): string {
  return SCOPES[scope] ?? scope;
}

// A guest cannot add top-level pages, so an app that adds to the inbox would be refused every time
// in a workspace where the person is one.
export function workspacesFor(
  scopes: readonly string[],
  workspaces: readonly HostedWorkspaceSummary[],
): HostedWorkspaceSummary[] {
  return workspaces.filter((w) => w.role !== "guest" || !scopes.includes("inbox:write"));
}

export type Redirect =
  { kind: "clipper" } | { kind: "extension"; id: string } | { kind: "site"; host: string };

// Firefox makes the host from the SHA-1 of the add-on's id: these are CLIPPER_EXTENSION_IDS.firefox.
export const FIREFOX_CLIPPER_HOSTS: readonly string[] = [
  "818b7fab7b63484c19d3445576815e44d5759949",
];

// Where approving sends the browser. It is the only thing on the page the app did not write about
// itself, so only Lydie's own extension goes without its id: any extension can call itself
// "Lydie Clipper".
export function redirectOf(host: string): Redirect {
  const [, id, domain] = /^([^.]+)\.(chromiumapp\.org|extensions\.allizom\.org)$/i.exec(host) ?? [];
  if (!id || !domain) return { kind: "site", host };
  const ours =
    domain.toLowerCase() === "chromiumapp.org"
      ? CLIPPER_EXTENSION_IDS.chrome
      : FIREFOX_CLIPPER_HOSTS;
  return ours.includes(id.toLowerCase()) ? { kind: "clipper" } : { kind: "extension", id };
}

// Only http(s) logos; anything else is not shown.
export function safeLogo(uri: string | null | undefined): string | null {
  if (!uri) return null;
  try {
    const url = new URL(uri);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}
