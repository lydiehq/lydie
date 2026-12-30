// Tokens encrypted with Electron's safeStorage (Keychain on macOS, DPAPI on Windows, the Secret
// Service/KWallet on Linux) and stored as base64 in userData/secrets.json.
import { readFileSync } from "node:fs";

import { PlatformError } from "@lydie/platform";
import { safeStorage } from "electron";

import { fileWriter } from "./file-writer.ts";
import type { FileWriter } from "./file-writer.ts";

// Answered without touching the keychain, so startup never triggers an OS prompt. Linux without
// a keyring falls back to a hard-coded key, which is not secure storage.
export function secureStorageExpected(): boolean {
  if (process.platform === "darwin" || process.platform === "win32") return true;
  return safeStorage.getSelectedStorageBackend() !== "basic_text";
}

// Shown where a sign-in or an API key cannot be kept. Linux: Chromium picks the keyring from the
// desktop environment, and finds none on some (a bare window manager, a minimal install), even
// with one running; `--password-store=gnome-libsecret` (or `kwallet6`) names it.
const NO_KEYCHAIN =
  process.platform === "linux"
    ? "Lydie found no keyring to keep your sign-in in. Install and unlock GNOME Keyring or KWallet " +
      "(or start Lydie with --password-store=gnome-libsecret), then try again."
    : "No OS keychain is available for secure storage";

export class SecretStore {
  private values: Record<string, string>;
  private readonly writer: FileWriter;

  constructor(file: string) {
    this.writer = fileWriter(file, { mode: 0o600 });
    try {
      this.values = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
    } catch {
      this.values = {};
    }
  }

  private async check() {
    if (!secureStorageExpected() || !(await safeStorage.isAsyncEncryptionAvailable())) {
      throw new PlatformError("unavailable", NO_KEYCHAIN);
    }
  }

  async get(key: string): Promise<string | null> {
    await this.check();
    const value = this.values[key];
    if (value === undefined) return null;
    let decrypted: Awaited<ReturnType<typeof safeStorage.decryptStringAsync>>;
    try {
      decrypted = await safeStorage.decryptStringAsync(Buffer.from(value, "base64"));
    } catch {
      // Encrypted with a key the OS no longer has (e.g. keychain reset).
      return null;
    }
    const { result, shouldReEncrypt } = decrypted;
    // Changed meanwhile, the newer value stays.
    if (shouldReEncrypt && this.values[key] === value) {
      await this.set(key, result).catch((error: unknown) => {
        // The secret is still good; the next read tries again.
        console.warn("[secrets] could not encrypt again", error);
      });
    }
    return result;
  }

  async set(key: string, value: string) {
    await this.check();
    this.values[key] = (await safeStorage.encryptStringAsync(value)).toString("base64");
    await this.persist();
  }

  async delete(key: string) {
    delete this.values[key];
    await this.persist();
  }

  private persist() {
    return this.writer.write(JSON.stringify(this.values));
  }
}
