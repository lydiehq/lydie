import { normaliseApiUrl } from "../connection.ts";

// The manifest's optional hosts: http only for these, so asking for any other is refused.
const HTTP_HOSTS = new Set(["localhost", "127.0.0.1"]);

// What is wrong with a server's address, or null when the clipper can ask to reach it.
export function serverProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(normaliseApiUrl(value));
  } catch {
    return "That isn’t a server address.";
  }
  if (url.protocol === "https:") return null;
  if (url.protocol !== "http:") return "That isn’t a server address.";
  return HTTP_HOSTS.has(url.hostname) ? null : "A server on another machine needs https.";
}
