import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import type { Seal } from "./seal.ts";

const NONCE = 12;
const TAG = 16;

// AES-256-GCM with one key for the workspace: nonce, ciphertext, tag. The document id is
// authenticated with it, so the relay cannot hand one document's update out as another's.
export function aesSeal(key: Uint8Array): Seal {
  if (key.byteLength !== 32) throw new Error("the key must be 32 bytes");
  return {
    seal(doc, plain) {
      const nonce = randomBytes(NONCE);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(Buffer.from(doc));
      const body = Buffer.concat([cipher.update(plain), cipher.final()]);
      return new Uint8Array(Buffer.concat([nonce, body, cipher.getAuthTag()]));
    },
    open(doc, sealed) {
      const bytes = Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength);
      const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, NONCE));
      decipher.setAAD(Buffer.from(doc));
      decipher.setAuthTag(bytes.subarray(bytes.length - TAG));
      const body = bytes.subarray(NONCE, bytes.length - TAG);
      return new Uint8Array(Buffer.concat([decipher.update(body), decipher.final()]));
    },
  };
}
