import { sha256Hex } from "@lydie/runtime";

export { sha256, sha256Bytes } from "@lydie/runtime";

const encoder = new TextEncoder();

// SHA-256 of a file's bytes or text, as hex (WebCrypto: Node, Bun and browsers alike).
export function hashOf(data: Uint8Array | string): Promise<string> {
  return sha256Hex(typeof data === "string" ? encoder.encode(data) : data);
}
