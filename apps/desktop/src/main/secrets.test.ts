import { afterEach, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const encoded = (value: string) => Buffer.from(`enc:${value}`);
let encrypt = async (value: string) => encoded(value);
mock.module("electron", () => ({
  safeStorage: {
    getSelectedStorageBackend: () => "gnome_libsecret",
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: (value: string) => encrypt(value),
    decryptStringAsync: async (data: Buffer) => {
      const text = data.toString();
      if (!/^(?:enc|old):/.test(text)) throw new Error("cannot decrypt");
      return { result: text.slice(4), shouldReEncrypt: text.startsWith("old:") };
    },
  },
}));
const { SecretStore } = await import("./secrets.ts");

const dirs: string[] = [];
afterEach(() => {
  encrypt = async (value) => encoded(value);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function storeWith(values: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "lydie-secrets-"));
  dirs.push(dir);
  const file = join(dir, "secrets.json");
  const base64 = Object.entries(values).map(([k, v]) => [k, Buffer.from(v).toString("base64")]);
  writeFileSync(file, JSON.stringify(Object.fromEntries(base64)));
  return { store: new SecretStore(file), file };
}

test("a token that cannot be encrypted again is still the token, now and after a restart", async () => {
  const { store, file } = storeWith({ session: "old:token" });
  encrypt = async () => {
    throw new Error("the keychain is locked");
  };
  expect(await store.get("session")).toBe("token");
  expect(await new SecretStore(file).get("session")).toBe("token");
  encrypt = async (value) => encoded(value);
  expect(await store.get("session")).toBe("token");
});

test("a value the system has no key for is none", async () => {
  const { store } = storeWith({ session: "someone else's" });
  expect(await store.get("session")).toBeNull();
});
