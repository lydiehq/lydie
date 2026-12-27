import { describe, expect, it } from "bun:test";

import { inboxCapture } from "@lydie/contract";

import type { Clip } from "./clip/build.ts";
import { captureInput } from "./connection.ts";
import type { CopyOptions, FetchedImage, ImageFetcher } from "./images.ts";
import {
  copyImages,
  copyImagesTo,
  MAX_IMAGES,
  remoteImages,
  sha256,
  sniffImageType,
  UploadsRefused,
} from "./images.ts";

const connection = {
  apiUrl: "https://api.example.com",
  workspaceId: "01a1d739-c692-22f5-eb34-f86b647e6e9d",
  token: "lyd_secret",
};

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function clip(markdown: string, over: Partial<Clip> = {}): Clip {
  return {
    type: "post",
    title: "Spring in the greenhouse",
    markdown,
    url: "https://www.instagram.com/p/CAR0usel1/",
    properties: { Site: "Instagram" },
    imagePrefix: "mossandfern-CAR0usel1",
    ...over,
  };
}

type Call = { url: string; method: string; body?: unknown };

// The API and the blob store: prepareUpload answers with an upload unless the bytes are stored.
function server(prepare: (body: { sha256: string }) => Response | null = () => null) {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    const method = init.method ?? "GET";
    if (method === "PUT") {
      calls.push({ url, method });
      return new Response(null, { status: 200 });
    }
    const body = JSON.parse(init.body as string) as { sha256: string };
    calls.push({ url, method, body });
    return (
      prepare(body) ??
      Response.json({
        upload: {
          method: "PUT",
          url: `https://api.example.com/v1/blobs/sha256/${body.sha256}?sig=x`,
          headers: { "Content-Type": "image/jpeg" },
          expiresAt: "2026-12-05T10:15:00.000Z",
        },
        maxBytes: 50_000_000,
      })
    );
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}

function images(byUrl: Record<string, FetchedImage | Error>): {
  fetched: string[];
  fetchImage: ImageFetcher;
} {
  const fetched: string[] = [];
  return {
    fetched,
    fetchImage: async (url) => {
      fetched.push(url);
      const image = byUrl[url] ?? new Error("not found");
      if (image instanceof Error) throw image;
      return image;
    },
  };
}

const jpeg = (n: number): FetchedImage => ({
  bytes: new Uint8Array([...JPEG, n]),
  contentType: "image/jpeg",
});

function options(over: Partial<CopyOptions> & Pick<CopyOptions, "fetchImage">): CopyOptions {
  return { hash: sha256, budgetMs: 2000, imageTimeoutMs: 1000, ...over };
}

describe("remoteImages", () => {
  it("lists remote images once each, outside code and links", () => {
    const markdown = [
      "![a](https://cdn.example.com/a.jpg?x=1&y=2)",
      '![a again](https://cdn.example.com/a.jpg?x=1&y=2 "title")',
      "![b \\[1\\]](<https://cdn.example.com/b c.jpg>)",
      "![c](https://cdn.example.com/c_(1).png)",
      "[![linked](https://cdn.example.com/linked.jpg)](https://example.com)",
      "`![code](https://cdn.example.com/code.jpg)`",
      "```\n![fenced](https://cdn.example.com/fenced.jpg)\n```",
      "![local](attachment:123) ![[already.jpg]] ![data](data:image/png;base64,AA==)",
    ].join("\n\n");
    expect(remoteImages(markdown)).toEqual([
      "https://cdn.example.com/a.jpg?x=1&y=2",
      "https://cdn.example.com/b c.jpg",
      "https://cdn.example.com/c_(1).png",
    ]);
  });

  it("leaves every kind of code alone", () => {
    const markdown = [
      "- do\n\n  ```\n  ![a](https://e.example.com/a.png)\n  ```",
      "``  ` ![b](https://e.example.com/b.png) ``",
      "> ~~~\n> ![c](https://e.example.com/c.png)\n> ~~~",
      "- see ![d](https://e.example.com/d.png)",
    ].join("\n\n");
    expect(remoteImages(markdown)).toEqual(["https://e.example.com/d.png"]);
  });

  it("takes at most the cap", () => {
    const markdown = Array.from({ length: 30 }, (_, i) => `![](https://e.example.com/${i}.jpg)`);
    expect(remoteImages(markdown.join("\n\n"))).toHaveLength(MAX_IMAGES);
  });
});

describe("copyImages", () => {
  it("uploads each picture and refers to it by a unique file name", async () => {
    const a = "https://cdn.example.com/v/a.jpg?sig=1";
    const b = "https://cdn.example.com/v/b.jpg?sig=2";
    const { calls, fetcher } = server((body) =>
      body.sha256 === "stored" ? Response.json({ upload: null, maxBytes: 1 }) : null,
    );
    const { fetched, fetchImage } = images({ [a]: jpeg(1), [b]: jpeg(2) });
    const progress: string[] = [];
    const result = await copyImages(
      connection,
      clip(`![](${a})\n\n![A fern](${b})\n\nCaption\n\n![again](${a})\n`),
      options({
        fetchImage,
        fetcher,
        onProgress: (done, total) => progress.push(`${done}/${total}`),
      }),
    );

    expect(fetched.sort()).toEqual([a, b]);
    expect(result.markdown).toBe(
      "![[mossandfern-CAR0usel1-1.jpg]]\n\n![[mossandfern-CAR0usel1-2.jpg]]\n\nCaption\n\n![[mossandfern-CAR0usel1-1.jpg]]\n",
    );
    expect(result.attachments?.map((x) => [x.filename, x.contentType, x.size])).toEqual([
      ["mossandfern-CAR0usel1-1.jpg", "image/jpeg", 8],
      ["mossandfern-CAR0usel1-2.jpg", "image/jpeg", 8],
    ]);
    expect(result.attachments?.[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(calls.filter((c) => c.method === "POST").map((c) => c.url)).toEqual([
      `https://api.example.com/v1/workspaces/${connection.workspaceId}/inbox/uploads`,
      `https://api.example.com/v1/workspaces/${connection.workspaceId}/inbox/uploads`,
    ]);
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(2);
    expect(progress.at(0)).toBe("0/2");
    expect(progress.at(-1)).toBe("2/2");

    const input = inboxCapture.input.parse(captureInput(connection.workspaceId, result));
    expect(input.attachments).toHaveLength(2);
    expect(input.type).toBe("post");
  });

  it("skips the upload of bytes the workspace already has", async () => {
    const a = "https://cdn.example.com/a.jpg";
    const { calls, fetcher } = server(() => Response.json({ upload: null, maxBytes: 1 }));
    const result = await copyImages(
      connection,
      clip(`![](${a})`),
      options({ fetchImage: images({ [a]: jpeg(1) }).fetchImage, fetcher }),
    );
    expect(result.attachments).toHaveLength(1);
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });

  it("leaves a picture linked when it can't be copied", async () => {
    const ok = "https://cdn.example.com/ok.jpg";
    const failing = "https://cdn.example.com/cors.jpg";
    const svg = "https://cdn.example.com/drawing.svg";
    const huge = "https://cdn.example.com/huge.jpg";
    const refused = "https://cdn.example.com/refused.jpg";
    const { fetcher } = server((body) =>
      body.sha256 === refusedHash
        ? Response.json({ error: { code: "invalid_input", message: "no" } }, { status: 400 })
        : null,
    );
    const refusedImage = jpeg(9);
    const refusedHash = await sha256(refusedImage.bytes);
    const markdown = [ok, failing, svg, huge, refused].map((u) => `![](${u})`).join("\n\n");
    const result = await copyImages(
      connection,
      clip(markdown),
      options({
        fetchImage: images({
          [ok]: jpeg(1),
          [failing]: new TypeError("Failed to fetch"),
          [svg]: { bytes: new TextEncoder().encode("<svg/>"), contentType: "image/svg+xml" },
          [huge]: { bytes: new Uint8Array(16 * 1024 * 1024), contentType: "image/jpeg" },
          [refused]: refusedImage,
        }).fetchImage,
        fetcher,
      }),
    );
    expect(result.markdown).toBe(
      [
        "![[mossandfern-CAR0usel1-1.jpg]]",
        ...[failing, svg, huge, refused].map((u) => `![](${u})`),
      ].join("\n\n"),
    );
    expect(result.attachments).toHaveLength(1);
  });

  it("saves as before when the server takes no uploads from this key", async () => {
    for (const status of [403, 404]) {
      const a = "https://cdn.example.com/a.jpg";
      const original = clip(`![](${a})\n\n![](https://cdn.example.com/b.jpg)`);
      const { calls, fetcher } = server(() =>
        Response.json({ error: { code: "not_found", message: "no" } }, { status }),
      );
      const result = await copyImages(
        connection,
        original,
        options({ fetchImage: images({ [a]: jpeg(1) }).fetchImage, fetcher, concurrency: 1 }),
      );
      expect(result).toBe(original);
      expect(calls).toHaveLength(1);
    }
  });

  it("gives up on what isn't done within the time budget", async () => {
    const slow = "https://cdn.example.com/slow.jpg";
    const fast = "https://cdn.example.com/fast.jpg";
    const fetchImage: ImageFetcher = (url, signal) =>
      url === fast
        ? Promise.resolve(jpeg(1))
        : new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    const started = Date.now();
    const result = await copyImages(
      connection,
      clip(`![](${slow})\n\n![](${fast})`),
      options({ fetchImage, fetcher: server().fetcher, budgetMs: 50 }),
    );
    expect(Date.now() - started).toBeLessThan(1000);
    expect(result.markdown).toBe(`![](${slow})\n\n![[mossandfern-CAR0usel1-1.jpg]]`);
  });

  it("names other clips' pictures after their addresses, by the bytes' type", async () => {
    const a = "https://one.example.com/photos/Garden%20view.jpeg?w=800";
    const b = "https://two.example.com/img/garden-view";
    const c = "https://three.example.com/";
    const result = await copyImages(
      connection,
      clip(`![](${a}) ![](${b}) ![](${c})`, { type: "article", imagePrefix: undefined }),
      options({
        fetchImage: images({
          [a]: jpeg(1),
          [b]: { bytes: PNG, contentType: "application/octet-stream" },
          [c]: jpeg(3),
        }).fetchImage,
        fetcher: server().fetcher,
      }),
    );
    expect(result.attachments?.map((x) => x.filename)).toEqual([
      "Garden-view.jpg",
      "garden-view.png",
      "image.jpg",
    ]);
  });

  it("keeps file names unique within a clip", async () => {
    const a = "https://one.example.com/photo.jpg";
    const b = "https://two.example.com/photo.jpg";
    const result = await copyImages(
      connection,
      clip(`![](${a})\n\n![](${b})`, { imagePrefix: undefined }),
      options({
        fetchImage: images({ [a]: jpeg(1), [b]: jpeg(2) }).fetchImage,
        fetcher: server().fetcher,
      }),
    );
    expect(result.markdown).toBe("![[photo.jpg]]\n\n![[photo-2.jpg]]");
  });

  it("leaves a clip without remote pictures alone", async () => {
    const original = clip("Just text");
    const result = await copyImages(
      connection,
      original,
      options({ fetchImage: images({}).fetchImage, fetcher: server().fetcher }),
    );
    expect(result).toBe(original);
  });
});

describe("copyImagesTo", () => {
  it("stores the bytes wherever the store puts them, and keeps what it can't take linked", async () => {
    const a = "https://cdn.example.com/a.jpg";
    const b = "https://cdn.example.com/b.jpg";
    const stored: string[] = [];
    const result = await copyImagesTo(
      async (image) => {
        if (image.bytes.at(-1) === 2) return false;
        stored.push(image.sha256);
        return true;
      },
      clip(`![](${a})\n\n![](${b})`),
      options({ fetchImage: images({ [a]: jpeg(1), [b]: jpeg(2) }).fetchImage }),
    );
    expect(result.markdown).toBe(`![[mossandfern-CAR0usel1-1.jpg]]\n\n![](${b})`);
    expect(result.attachments?.map((x) => x.sha256)).toEqual(stored);
  });

  it("a store that takes no files leaves the clip as it was", async () => {
    const a = "https://cdn.example.com/a.jpg";
    const original = clip(`![](${a})`);
    const result = await copyImagesTo(
      async () => {
        throw new UploadsRefused();
      },
      original,
      options({ fetchImage: images({ [a]: jpeg(1) }).fetchImage }),
    );
    expect(result).toBe(original);
  });
});

describe("sniffImageType", () => {
  it("knows the common formats by their first bytes", () => {
    expect(sniffImageType(JPEG)).toBe("image/jpeg");
    expect(sniffImageType(PNG)).toBe("image/png");
    expect(sniffImageType(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffImageType(new TextEncoder().encode("<svg"))).toBeNull();
  });
});
