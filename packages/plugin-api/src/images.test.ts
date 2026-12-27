import { expect, test } from "bun:test";

import { loadImageUrl } from "./images.ts";

const id = "01a22829-018b-74e7-a3c2-b48441ad945b";
const PROXY = "https://api.example/v1/images?url=";

function attachments(hosted: boolean) {
  const asked: string[] = [];
  return {
    asked,
    url: async (attachmentId: string) => `blob:file-${attachmentId}`,
    ...(hosted
      ? {
          remoteImageUrl: async (url: string) => {
            asked.push(url);
            return `${PROXY}${encodeURIComponent(url)}`;
          },
        }
      : {}),
  };
}

const urlOf = (source: ReturnType<typeof attachments>, src: string) =>
  new Promise<string | null>((resolve) => loadImageUrl(source, src, resolve));

test("in a cloud workspace a remote image never loads from its own host", async () => {
  const source = attachments(true);
  for (const src of ["https://evil.test/p.png?d=note", "http://evil.test/p.png", "//evil.test/p"]) {
    expect(await urlOf(source, src)).toStartWith(PROXY);
  }
  expect(source.asked).toEqual([
    "https://evil.test/p.png?d=note",
    "http://evil.test/p.png",
    "https://evil.test/p",
  ]);
});

test("attachments load from their file, inline images as they are, in both kinds of workspace", async () => {
  for (const hosted of [true, false]) {
    const source = attachments(hosted);
    expect(await urlOf(source, `attachment:${id}`)).toBe(`blob:file-${id}`);
    expect(await urlOf(source, `https://api.lydie.co/v1/attachments/${id}/content?sig=x`)).toBe(
      `blob:file-${id}`,
    );
    expect(await urlOf(source, id)).toBe(`blob:file-${id}`);
    expect(await urlOf(source, "data:image/png;base64,AAAA")).toBe("data:image/png;base64,AAAA");
    expect(await urlOf(source, "javascript:alert(1)")).toBeNull();
    expect(source.asked).toEqual([]);
  }
});

test("a local workspace loads remote images directly", async () => {
  expect(await urlOf(attachments(false), "https://example.com/a.png")).toBe(
    "https://example.com/a.png",
  );
});

test("an image that got no address while offline is asked for again by the next view", async () => {
  let isOnline = false;
  const source = {
    url: async () => null,
    remoteImageUrl: async (url: string) => (isOnline ? `${PROXY}${encodeURIComponent(url)}` : null),
  };
  const show = () =>
    new Promise<string | null>((resolve) =>
      loadImageUrl(source, "https://example.com/a.png", resolve),
    );
  expect(await show()).toBeNull();
  isOnline = true;
  expect(await show()).toStartWith(PROXY);
});

test("the same image is signed once", async () => {
  const source = attachments(true);
  await Promise.all([urlOf(source, "https://a.test/x.png"), urlOf(source, "https://a.test/x.png")]);
  await urlOf(source, "https://a.test/x.png");
  expect(source.asked).toEqual(["https://a.test/x.png"]);
});
