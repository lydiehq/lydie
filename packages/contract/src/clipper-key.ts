// A clipper key: what the web clipper needs to add to a hosted workspace's inbox, in one string to
// paste. Settings → Agents & API shows one for a capture-only token (inbox:write); the clipper
// reads it. It holds the token, so it is as secret as the token.
//
//   lydie-clip:<base64url of {"v":1,"apiUrl":…,"workspaceId":…,"token":…}>

export type ClipperConnection = { apiUrl: string; workspaceId: string; token: string };

export const CLIPPER_KEY_PREFIX = "lydie-clip:";

function base64url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64url(value: string): string {
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
}

export function encodeClipperKey(connection: ClipperConnection): string {
  const { apiUrl, workspaceId, token } = connection;
  return CLIPPER_KEY_PREFIX + base64url(JSON.stringify({ v: 1, apiUrl, workspaceId, token }));
}

// The connection in a clipper key, or null when it is not one (or not one this version reads).
export function decodeClipperKey(key: string): ClipperConnection | null {
  const raw = key.trim();
  if (!raw.startsWith(CLIPPER_KEY_PREFIX)) return null;
  try {
    const value = JSON.parse(fromBase64url(raw.slice(CLIPPER_KEY_PREFIX.length))) as Record<
      string,
      unknown
    >;
    const { v, apiUrl, workspaceId, token } = value;
    if (v !== 1) return null;
    if (typeof apiUrl !== "string" || typeof workspaceId !== "string" || typeof token !== "string")
      return null;
    if (!/^https?:$/.test(new URL(apiUrl).protocol) || !workspaceId || !token) return null;
    return { apiUrl, workspaceId, token };
  } catch {
    return null;
  }
}
