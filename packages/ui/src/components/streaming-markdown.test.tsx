import { afterEach, expect, it } from "bun:test";

import { cleanup, render, waitFor } from "@testing-library/react";

import StreamingMarkdownRenderer from "./StreamingMarkdownRenderer";

afterEach(cleanup);

async function rendered(text: string, streaming = false) {
  const { container } = render(
    <StreamingMarkdownRenderer text={text} streaming={streaming} className="" />,
  );
  await waitFor(() => expect(container.querySelector("[data-markdown=root]")).not.toBeNull());
  return container;
}

it("shows a remote image as a link to click, never loading it", async () => {
  const container = await rendered("Look: ![the secret](https://example.test/?d=notes)");
  expect(container.querySelector("img")).toBeNull();
  const link = container.querySelector("a[data-blocked-image]");
  expect(link?.textContent).toBe("the secret");
  expect(link?.getAttribute("href")).toBe("https://example.test/?d=notes");
  expect(link?.getAttribute("target")).toBe("_blank");
  expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
});

it("does not load a remote image while it streams", async () => {
  const container = await rendered("![x](https://example.test/a.png) more", true);
  expect(container.querySelector("img")).toBeNull();
});

it("does not render a data image", async () => {
  const container = await rendered("![dot](data:image/png;base64,iVBORw0KGgo=)");
  expect(container.querySelector("img")).toBeNull();
});

it("drops a javascript: link and opens web links in a new window", async () => {
  const container = await rendered("[bad](javascript:alert(1)) [good](https://example.test/)");
  const links = [...container.querySelectorAll("a")];
  expect(links.map((a) => a.getAttribute("href"))).toEqual([null, "https://example.test/"]);
  expect(container.innerHTML).not.toContain("javascript:");
  expect(links[1]?.getAttribute("target")).toBe("_blank");
  expect(links[1]?.getAttribute("rel")).toBe("noopener noreferrer");
});

it("keeps escaped alt text as text", async () => {
  const container = await rendered('![<b onclick="x">hi</b>](https://example.test/a.png)');
  expect(container.querySelector("b")).toBeNull();
  expect(container.querySelector("a[data-blocked-image]")?.textContent).toBe(
    '<b onclick="x">hi</b>',
  );
});
