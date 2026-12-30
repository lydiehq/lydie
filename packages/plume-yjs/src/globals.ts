// What yjs and lib0 look for on the global object when their modules load, for a bare
// JavaScriptCore context that has only the language. Import it before anything that imports yjs.
import { decodeUtf8, fromBinary, toBinary } from "./utf8";

type Crypto = { getRandomValues<T extends ArrayBufferView>(array: T): T };
const root = globalThis as unknown as {
  crypto?: Crypto;
  TextEncoder?: unknown;
  TextDecoder?: unknown;
};

const MISSING =
  "plume-yjs: globalThis.crypto.getRandomValues is missing. The embedder must provide it: " +
  "client ids drawn from a weak source collide, and two clients with one id corrupt a document.";

export function requireRandom() {
  if (typeof root.crypto?.getRandomValues !== "function" || root.crypto === placeholder)
    throw new Error(MISSING);
}

// lib0 binds `crypto.getRandomValues` as it loads and would fail right there, before anyone can
// be told why. This lets it load, and passes on to the embedder's when it comes later.
const placeholder: Crypto = {
  getRandomValues(array) {
    requireRandom();
    return root.crypto!.getRandomValues(array);
  },
};
root.crypto ??= placeholder;

// Without one, lib0 encodes with `encodeURIComponent`, which throws on half a surrogate pair (in
// the middle of a write to the document). An encoder makes it U+FFFD, as every browser's does.
if (typeof root.TextEncoder === "undefined") {
  root.TextEncoder = class {
    readonly encoding = "utf-8";
    encode(text = "") {
      return fromBinary(toBinary(text));
    }
    encodeInto(text: string, target: Uint8Array) {
      const binary = toBinary(text);
      for (let index = 0; index < binary.length; index++) target[index] = binary.charCodeAt(index);
      return { read: text.length, written: binary.length };
    }
  };
}

// lib0's own fallback decodes a character at a time, which is a third of the time a page takes to
// open. Of the interface only what lib0 uses: whole strings, and an error for bad bytes.
if (typeof root.TextDecoder === "undefined") {
  root.TextDecoder = class {
    readonly encoding = "utf-8";
    decode(bytes?: Uint8Array) {
      return bytes ? decodeUtf8(bytes) : "";
    }
  };
}
