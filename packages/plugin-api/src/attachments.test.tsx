import { expect, spyOn, test } from "bun:test";

import type { Attachment } from "@lydie/contract";
import { useImageUrl } from "@lydie/ui";
import { renderToString } from "react-dom/server";

import {
  loadAttachmentBytes,
  loadAttachmentUrl,
  useAttachmentNamed,
  watchImageFile,
} from "./attachments.ts";
import type { Backend, LiveState } from "./backend.ts";
import { BackendProvider } from "./react.tsx";

const attachment = (id: string, filename: string, documentId: string | null = null) =>
  ({ id, filename, documentId }) as Attachment;

function backendWith(state: LiveState<Attachment>) {
  return {
    info: { mode: "local", workspaceId: "ws", persistent: true },
    live: () => ({ key: "attachment.list", getSnapshot: () => state, subscribe: () => () => {} }),
  } as unknown as Backend;
}

function Probe({ filename, documentId }: { filename: string | null; documentId?: string }) {
  const { attachment, isLoading } = useAttachmentNamed(filename, documentId);
  return isLoading ? "loading" : (attachment?.id ?? "none");
}

const show = (state: LiveState<Attachment>, filename: string | null, documentId?: string) =>
  renderToString(
    <BackendProvider backend={backendWith(state)}>
      <Probe filename={filename} documentId={documentId} />
    </BackendProvider>,
  );

test("an attachment by file name: case-insensitive, from a path, the first of a name", () => {
  const state: LiveState<Attachment> = {
    data: [
      attachment("a", "Cover.PNG"),
      attachment("b", "notes.pdf"),
      attachment("c", "cover.png"),
    ],
    isLoading: false,
    error: undefined,
  };
  expect(show(state, "cover.png")).toBe("a");
  expect(show(state, "assets/Notes.pdf")).toBe("b");
  expect(show(state, "missing.png")).toBe("none");
  expect(show(state, null)).toBe("none");
  expect(show({ data: [], isLoading: true, error: undefined }, "cover.png")).toBe("loading");
});

test("two pages with an image.png each show their own, then a workspace file's", () => {
  // Newest first, as `attachment.list` returns them.
  const state: LiveState<Attachment> = {
    data: [
      attachment("b", "image.png", "page-b"),
      attachment("shared", "image.png"),
      attachment("a", "image.png", "page-a"),
    ],
    isLoading: false,
    error: undefined,
  };
  expect(show(state, "image.png", "page-a")).toBe("a");
  expect(show(state, "image.png", "page-b")).toBe("b");
  expect(show(state, "image.png", "page-c")).toBe("shared");
});

test("files of a folder that share a name are told apart by the path a link names", () => {
  const state: LiveState<Attachment> = {
    data: [attachment("a", "A/image.png"), attachment("b", "Trips/B/image.png")],
    isLoading: false,
    error: undefined,
  };
  expect(show(state, "A/image.png")).toBe("a");
  expect(show(state, "b/image.png")).toBe("b");
  expect(show(state, "image.png")).toBe("a");
});

test("a Markdown image's relative path finds the workspace's file, also one that arrives later", () => {
  let state: LiveState<Attachment> = { data: [], isLoading: true, error: undefined };
  let changed = () => {};
  const backend = {
    info: { mode: "local", workspaceId: "ws", persistent: true },
    live: () => ({
      key: "attachment.list",
      getSnapshot: () => state,
      subscribe: (listener: () => void) => {
        changed = listener;
        return () => (changed = () => {});
      },
    }),
  } as unknown as Backend;
  const found: (string | null)[] = [];
  const stop = watchImageFile(backend, "../assets/old%20map.png", null, (id) => found.push(id));
  expect(found).toEqual([]);
  state = { data: [], isLoading: false, error: undefined };
  changed();
  state = { ...state, data: [attachment("map", "old map.png")] };
  changed();
  changed();
  expect(found).toEqual([null, "map"]);
  stop();
  const elsewhere: (string | null)[] = [];
  watchImageFile(backend, "https://example.com/old%20map.png", null, (id) => elsewhere.push(id));
  expect(elsewhere).toEqual([null]);
});

function deferred() {
  let resolve!: (url: string | null) => void;
  const promise = new Promise<string | null>((r) => (resolve = r));
  return { promise, resolve };
}

async function until(done: () => boolean) {
  const deadline = Date.now() + 2000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 1));
  }
}

test("an attachment URL that arrives after the cancel is revoked, not shown", async () => {
  const revoke = spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  try {
    const d = deferred();
    const shown: (string | null)[] = [];
    const cancel = loadAttachmentUrl(
      () => d.promise,
      "a",
      (url) => shown.push(url),
    );
    cancel();
    d.resolve("blob:late");
    // loadAttachmentUrl subscribed to this promise first, so its handler has run by now.
    await d.promise;
    expect(shown).toEqual([]);
    expect(revoke).toHaveBeenCalledWith("blob:late");
  } finally {
    revoke.mockRestore();
  }
});

test("an attachment URL is shown, then revoked on cancel; other URLs are left alone", async () => {
  const revoke = spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  try {
    const shown: (string | null)[] = [];
    const cancel = loadAttachmentUrl(
      async (id) => `blob:${id}`,
      "a",
      (url) => shown.push(url),
    );
    await until(() => shown.length === 1);
    expect(shown).toEqual(["blob:a"]);
    expect(revoke).not.toHaveBeenCalled();
    cancel();
    expect(revoke).toHaveBeenCalledWith("blob:a");
    revoke.mockClear();
    const shownFile: (string | null)[] = [];
    const cancelFile = loadAttachmentUrl(
      async () => "file:///x.png",
      "b",
      (url) => shownFile.push(url),
    );
    await until(() => shownFile.length === 1);
    cancelFile();
    expect(revoke).not.toHaveBeenCalled();
  } finally {
    revoke.mockRestore();
  }
});

function ImageProbe({ src }: { src: string }) {
  return useImageUrl(src) ?? "none";
}

test("a cloud workspace never hands out a remote image's own address, a local one does", () => {
  const render = (attachments: Partial<Backend["attachments"]>) =>
    renderToString(
      <BackendProvider
        backend={
          {
            ...backendWith({ data: [], isLoading: false, error: undefined }),
            attachments,
          } as Backend
        }
      >
        <ImageProbe src="https://example.com/a.png?d=note" />
      </BackendProvider>,
    );
  const url = async () => null;
  expect(render({ url, remoteImageUrl: async () => "https://api/v1/images?…" })).toBe("none");
  expect(render({ url })).toBe("https://example.com/a.png?d=note");
});

test("attachment bytes come from this device first, else from the server's link", async () => {
  const here = new Uint8Array([1, 2]);
  const fetched: string[] = [];
  const fakeFetch = (async (url: string) => {
    fetched.push(url);
    return new Response(new Uint8Array([7]));
  }) as unknown as typeof fetch;
  const local = { read: async () => here, url: async () => "https://api/x" };
  expect(await loadAttachmentBytes(local, "a", fakeFetch)).toBe(here);
  expect(fetched).toEqual([]);

  const remote = { read: async () => null, url: async () => "https://api/x" };
  expect([...(await loadAttachmentBytes(remote, "a", fakeFetch))!]).toEqual([7]);
  expect(fetched).toEqual(["https://api/x"]);

  const nowhere = { read: async () => null, url: async () => null };
  expect(await loadAttachmentBytes(nowhere, "a", fakeFetch)).toBeNull();
});

test("attachment bytes behind an object URL are not fetched (a page's CSP forbids it)", async () => {
  const revoke = spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  try {
    const old = { url: async () => "blob:x" };
    expect(
      await loadAttachmentBytes(old, "a", (() => {
        throw new Error("fetched");
      }) as unknown as typeof fetch),
    ).toBeNull();
    expect(revoke).toHaveBeenCalledWith("blob:x");
  } finally {
    revoke.mockRestore();
  }
});
