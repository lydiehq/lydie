import { describe, expect, test } from "bun:test";

import { netGetText } from "./net-get.ts";

const publicLookup = async () => ["151.101.1.1"];

function fakeFetch(answers: Record<string, () => Response>) {
  const calls: string[] = [];
  const impl = (async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : input.toString();
    calls.push(url);
    const answer = answers[url];
    if (!answer) throw new Error(`unexpected ${url}`);
    return answer();
  }) as typeof fetch;
  return { impl, calls };
}

describe("netGetText", () => {
  test("returns the text, type and status of an https answer", async () => {
    const { impl } = fakeFetch({
      "https://letterboxd.com/dave/rss/": () =>
        new Response("<rss/>", { headers: { "content-type": "application/rss+xml" } }),
    });
    const res = await netGetText("https://letterboxd.com/dave/rss/", {
      fetch: impl,
      lookup: publicLookup,
    });
    expect(res).toEqual({
      status: 200,
      contentType: "application/rss+xml",
      text: "<rss/>",
      url: "https://letterboxd.com/dave/rss/",
    });
  });

  test("refuses http, local names and names that resolve to the local network", async () => {
    const { impl, calls } = fakeFetch({});
    await expect(netGetText("http://example.com/", { fetch: impl })).rejects.toThrow(/https/);
    await expect(netGetText("https://localhost/", { fetch: impl })).rejects.toThrow(/https/);
    await expect(
      netGetText("https://sneaky.example.com/", {
        fetch: impl,
        lookup: async () => ["93.184.216.34", "127.0.0.1"],
      }),
    ).rejects.toThrow(/internet/);
    expect(calls).toEqual([]);
  });

  test("checks every redirect", async () => {
    const { impl, calls } = fakeFetch({
      "https://feeds.example.com/a": () =>
        new Response(null, { status: 302, headers: { location: "https://192.168.1.1/admin" } }),
    });
    await expect(
      netGetText("https://feeds.example.com/a", { fetch: impl, lookup: publicLookup }),
    ).rejects.toThrow(/internet/);
    expect(calls).toEqual(["https://feeds.example.com/a"]);
  });

  test("follows redirects to public addresses", async () => {
    const { impl } = fakeFetch({
      "https://a.example.com/": () =>
        new Response(null, { status: 301, headers: { location: "/feed" } }),
      "https://a.example.com/feed": () => new Response("ok"),
    });
    const res = await netGetText("https://a.example.com/", { fetch: impl, lookup: publicLookup });
    expect(res.text).toBe("ok");
    expect(res.url).toBe("https://a.example.com/feed");
  });

  test("stops reading past the size limit", async () => {
    const { impl } = fakeFetch({
      "https://big.example.com/": () => new Response("x".repeat(2000)),
    });
    await expect(
      netGetText("https://big.example.com/", { fetch: impl, lookup: publicLookup, maxBytes: 1000 }),
    ).rejects.toThrow(/too large/);
  });
});
