// Bundled into a page by `relay-storage.e2e.ts`: IndexedDB is only in a browser.
import { indexedDbStorage } from "@lydie/relay/browser";
import { storageScenarios } from "@lydie/relay/testing/storage";

// Resolves with what went wrong, or null.
async function run(index: number): Promise<string | null> {
  const name = crypto.randomUUID();
  try {
    await storageScenarios[index]!.run(() => indexedDbStorage(name));
    return null;
  } catch (error) {
    return error instanceof Error ? (error.stack ?? error.message) : String(error);
  }
}

Object.assign(globalThis, { run });
