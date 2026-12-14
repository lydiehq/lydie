import { describe, expect, it } from "bun:test";

import type { AttachmentTextRecord } from "@lydie/contract";
import type { Backend } from "@lydie/plugin-api";
import type { TextRecognizer } from "@lydie/runtime/attachment-text";

import { indexAttachmentTexts } from "./attachment-texts.ts";

const recognizer: TextRecognizer = {
  engine: "fake",
  engineVersion: "1",
  accepts: () => true,
  recognize: async (data) => ({
    source: "text-layer",
    pages: [{ page: 1, text: new TextDecoder().decode(data) }],
  }),
};

function fakeBackend() {
  const files = new Map<string, string>();
  const records = new Map<string, AttachmentTextRecord>();
  const listeners = new Set<() => void>();
  const backend = {
    info: { mode: "local", workspaceId: "ws1", persistent: true },
    live: () => ({
      key: "files",
      getSnapshot: () => ({ data: [], isLoading: false, error: null }),
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    }),
    attachments: {
      texts: {
        pending: async ({ after, limit }: { after?: string; limit: number }) =>
          [...files.keys()]
            .filter((sha256) => !records.has(sha256) && (after === undefined || sha256 > after))
            .sort()
            .slice(0, limit)
            .map((sha256) => ({ sha256, contentType: "application/pdf", filename: "a.pdf" })),
        bytes: async (sha256: string) => new TextEncoder().encode(files.get(sha256) ?? ""),
        put: async (record: AttachmentTextRecord) => void records.set(record.sha256, record),
      },
    },
  } as unknown as Pick<Backend, "info" | "live" | "attachments">;
  const added = (sha256: string, text: string) => {
    files.set(sha256, text);
    for (const listener of listeners) listener();
  };
  return { backend, records, added, listeners };
}

async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(done()).toBe(true);
}

describe("indexAttachmentTexts", () => {
  it("reads the files that are here, then each one that arrives", async () => {
    const { backend, records, added, listeners } = fakeBackend();
    added("a", "first");
    const stop = indexAttachmentTexts(backend, { recognizer, settleMs: 1 });
    await until(() => records.has("a"));
    added("b", "second");
    await until(() => records.has("b"));
    expect(records.get("b")?.pages).toEqual([{ page: 1, text: "second" }]);
    stop();
    expect(listeners.size).toBe(0);
    added("c", "third");
    await new Promise((r) => setTimeout(r, 30));
    expect(records.has("c")).toBe(false);
  });

  it("does nothing where the backend takes no texts", () => {
    const { backend, listeners } = fakeBackend();
    const stop = indexAttachmentTexts(
      { ...backend, attachments: { ...backend.attachments, texts: undefined } } as never,
      { recognizer },
    );
    expect(listeners.size).toBe(0);
    stop();
  });
});
