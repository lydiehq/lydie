// Strings of one character per byte. The language's own `encodeURIComponent` and `unescape` do
// the work natively: a loop over characters costs far more where there is no JIT.
declare function unescape(text: string): string;
declare function escape(text: string): string;

// More arguments than this may overflow a call.
const CHUNK = 0x4000;

// Throws on bytes that are not UTF-8.
export function decodeUtf8(bytes: Uint8Array): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += CHUNK) {
    const chunk = bytes.length <= CHUNK ? bytes : bytes.subarray(at, at + CHUNK);
    binary += String.fromCharCode.apply(null, chunk as unknown as number[]);
  }
  return /[\x80-\xff]/.test(binary) ? decodeURIComponent(escape(binary)) : binary;
}

export function toBinary(text: string): string {
  try {
    return unescape(encodeURIComponent(text));
  } catch {
    // Half a surrogate pair has no UTF-8.
    const whole = text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, (found) =>
      found.length === 2 ? found : "\uFFFD",
    );
    return unescape(encodeURIComponent(whole));
  }
}

export function fromBinary(binary: string): Uint8Array {
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
