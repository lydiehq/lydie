// What the shared core uses and Hermes with Expo's runtime lacks. Imported first, by index.ts.
// Already there: TextEncoder/TextDecoder, structuredClone, URL, btoa/atob, queueMicrotask,
// performance, Intl.
import { CryptoDigestAlgorithm, digest, getRandomValues, randomUUID } from "expo-crypto";

const DIGESTS: Record<string, CryptoDigestAlgorithm> = {
  "SHA-1": CryptoDigestAlgorithm.SHA1,
  "SHA-256": CryptoDigestAlgorithm.SHA256,
  "SHA-384": CryptoDigestAlgorithm.SHA384,
  "SHA-512": CryptoDigestAlgorithm.SHA512,
};

const subtle = {
  async digest(algorithm: string | { name: string }, data: BufferSource): Promise<ArrayBuffer> {
    const name = typeof algorithm === "string" ? algorithm : algorithm.name;
    const known = DIGESTS[name.toUpperCase()];
    if (!known) throw new Error(`crypto.subtle.digest: ${name} is not supported`);
    return digest(known, data);
  },
};

const host = globalThis as unknown as { crypto?: Record<string, unknown> };
const crypto = (host.crypto ??= {});
// Each only where missing: a later Hermes or Expo may bring its own.
crypto.getRandomValues ??= getRandomValues;
crypto.randomUUID ??= randomUUID;
crypto.subtle ??= subtle;

// React Native's AbortSignal lacks it, and `@lydie/sync` calls it. Its types know neither.
type Signal = { aborted: boolean; reason?: unknown; throwIfAborted?: () => void };
(AbortSignal.prototype as Signal).throwIfAborted ??= function (this: Signal) {
  if (this.aborted) throw this.reason ?? new DOMException("Aborted", "AbortError");
};

// ES2023, which Bun has, so only the app itself shows that Hermes does not. Not enumerable: a
// `for in` over an array must not find them.
const copies: Record<string, (this: unknown[], ...args: never[]) => unknown[]> = {
  toSorted(compare?: (a: unknown, b: unknown) => number) {
    return this.slice().sort(compare);
  },
  toReversed() {
    return this.slice().reverse();
  },
  toSpliced(...args: [number, number, ...unknown[]]) {
    const copy = this.slice();
    copy.splice(...args);
    return copy;
  },
};
for (const [name, value] of Object.entries(copies)) {
  if (name in Array.prototype) continue;
  Object.defineProperty(Array.prototype, name, { value, writable: true, configurable: true });
}
