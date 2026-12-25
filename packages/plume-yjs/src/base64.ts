// Base64 without `atob`, `btoa` or `Buffer`. Newer JavaScriptCore (Safari 18.2, iOS 18.2) has it
// natively on Uint8Array, which matters for a whole page's state where there is no JIT.
type Native = {
  fromBase64?: (text: string) => Uint8Array;
  prototype: { toBase64?: (this: Uint8Array) => string };
};
const native = Uint8Array as unknown as Native;

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VALUES = new Uint8Array(128).fill(255);
for (let index = 0; index < 64; index++) VALUES[ALPHABET.charCodeAt(index)] = index;

export function encodeBase64Portable(bytes: Uint8Array): string {
  const parts: string[] = [];
  let out = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const left = bytes.length - index;
    const group = (bytes[index]! << 16) | ((bytes[index + 1] ?? 0) << 8) | (bytes[index + 2] ?? 0);
    out +=
      ALPHABET[group >> 18]! +
      ALPHABET[(group >> 12) & 63]! +
      (left > 1 ? ALPHABET[(group >> 6) & 63]! : "=") +
      (left > 2 ? ALPHABET[group & 63]! : "=");
    if (out.length > 8000) {
      parts.push(out);
      out = "";
    }
  }
  parts.push(out);
  return parts.join("");
}

export function decodeBase64Portable(text: string): Uint8Array {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 61) end--;
  if (text.length % 4 !== 0 || text.length - end > 2) throw invalid();
  const bytes = new Uint8Array(Math.floor((end * 3) / 4));
  let at = 0;
  let group = 0;
  let bits = 0;
  for (let index = 0; index < end; index++) {
    const value = VALUES[text.charCodeAt(index)] ?? 255;
    if (value === 255) throw invalid();
    group = ((group << 6) | value) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[at++] = (group >> bits) & 255;
    }
  }
  return bytes;
}

const invalid = () => new Error("plume-yjs: not base64");

export function encodeBase64(bytes: Uint8Array): string {
  const encode = native.prototype.toBase64;
  return encode ? encode.call(bytes) : encodeBase64Portable(bytes);
}

export function decodeBase64(text: string): Uint8Array {
  if (!native.fromBase64) return decodeBase64Portable(text);
  try {
    return native.fromBase64(text);
  } catch {
    throw invalid();
  }
}
