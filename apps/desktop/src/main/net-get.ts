// `platform.net.getText` (packages/platform/src/types.ts `Net`): an https GET made here, in the
// main process, so a page can read feeds that send no CORS headers (a Letterboxd RSS). Refuses
// addresses on this computer and the local network, before the request (the URL and every
// address its name resolves to) and on every redirect. Electron-free so it is unit-tested directly.
import { lookup as dnsLookup } from "node:dns/promises";

import { isPrivateAddress, isPublicHttpsUrl, NET_MAX_BYTES, PlatformError } from "@lydie/platform";
import type { NetResponse } from "@lydie/platform";

export type NetGetDeps = {
  fetch?: typeof fetch;
  // Every address a host name resolves to.
  lookup?: (host: string) => Promise<string[]>;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
};

const defaultLookup = async (host: string) =>
  (await dnsLookup(host, { all: true })).map((a) => a.address);

async function checkTarget(url: string, lookup: (host: string) => Promise<string[]>) {
  if (!isPublicHttpsUrl(url)) {
    throw new PlatformError("invalid-argument", "Only https addresses on the internet");
  }
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  let addresses: string[];
  try {
    addresses = await lookup(host);
  } catch {
    throw new PlatformError("not-found", `Could not find ${host}`);
  }
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
    throw new PlatformError("invalid-argument", "Only https addresses on the internet");
  }
}

export async function netGetText(url: string, deps: NetGetDeps = {}): Promise<NetResponse> {
  const fetchImpl = deps.fetch ?? fetch;
  const lookup = deps.lookup ?? defaultLookup;
  const maxBytes = deps.maxBytes ?? NET_MAX_BYTES;
  const signal = AbortSignal.timeout(deps.timeoutMs ?? 15_000);

  let current = url;
  for (let hop = 0; ; hop++) {
    await checkTarget(current, lookup);
    const response = await fetchImpl(current, {
      method: "GET",
      redirect: "manual",
      credentials: "omit",
      headers: { accept: "application/rss+xml, application/xml, application/json, text/*" },
      signal,
    });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      if (hop >= (deps.maxRedirects ?? 5)) {
        throw new PlatformError("unavailable", "Too many redirects");
      }
      current = new URL(location, current).toString();
      continue;
    }
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (declared > maxBytes) throw new PlatformError("unavailable", "The answer is too large");
    const text = await readCapped(response, maxBytes);
    return {
      status: response.status,
      contentType: response.headers.get("content-type"),
      text,
      url: current,
    };
  }
}

async function readCapped(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new PlatformError("unavailable", "The answer is too large");
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}
