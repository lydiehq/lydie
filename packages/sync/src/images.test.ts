import { expect, test } from "bun:test";

import type { ApiClient } from "./http.ts";
import { createImageProxy } from "./images.ts";

function fakeApi(fail = false) {
  const posts: Array<{ path: string; urls: string[] }> = [];
  const api = {
    post: async (path: string, body: { urls: string[] }) => {
      posts.push({ path, urls: body.urls });
      if (fail) throw new Error("offline");
      return { urls: body.urls.map((url) => `proxy:${url}`) };
    },
  } as unknown as ApiClient;
  return { api, posts };
}

test("the images a page shows at once are signed in one request, each once", async () => {
  const { api, posts } = fakeApi();
  const proxy = createImageProxy(api, "ws");
  expect(await Promise.all([proxy("https://a/1"), proxy("https://a/2")])).toEqual([
    "proxy:https://a/1",
    "proxy:https://a/2",
  ]);
  expect(await proxy("https://a/1")).toBe("proxy:https://a/1");
  expect(posts).toEqual([
    { path: "/v1/workspaces/ws/images/proxy-urls", urls: ["https://a/1", "https://a/2"] },
  ]);
});

test("offline shows nothing and asks again next time", async () => {
  const { api, posts } = fakeApi(true);
  const proxy = createImageProxy(api, "ws");
  expect(await proxy("https://a/1")).toBeNull();
  expect(await proxy("https://a/1")).toBeNull();
  expect(posts).toHaveLength(2);
});
