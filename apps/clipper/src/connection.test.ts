import { describe, expect, it } from "bun:test";

import { inboxCapture } from "@lydie/contract";

import type { Clip } from "./clip/build.ts";
import { capture, CaptureError, captureInput, landedIn } from "./connection.ts";

const connection = {
  apiUrl: "https://api.lydie.co",
  workspaceId: "01a1d739-c692-22f5-eb34-f86b647e6e9d",
  token: "lyd_secret",
};

const clip: Clip = {
  type: "article",
  title: "A post",
  markdown: "Text\n",
  url: "https://example.com/post",
  properties: { Site: "example.com" },
};

describe("capture", () => {
  it("sends inbox.capture's input, which the contract accepts", () => {
    const input = captureInput(connection.workspaceId, clip);
    expect(inboxCapture.input.parse(input)).toMatchObject({
      title: "A post",
      url: "https://example.com/post",
      type: "article",
      properties: { Site: "example.com" },
    });
  });

  it("a page without a title is named by its address, cut to what a title may hold", () => {
    const url = `https://example.com/${"a".repeat(400)}`;
    const input = inboxCapture.input.parse(
      captureInput(connection.workspaceId, { ...clip, title: " ", url }),
    );
    expect(input.title).toBe(url.slice(0, 255));
    expect(input.url).toBe(url);
  });

  it("posts to the workspace's inbox with the token", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Response.json({ inboxId: "i", documentId: "d", created: true });
    }) as unknown as typeof fetch;
    const result = await capture(
      { ...connection, apiUrl: "https://api.lydie.co/v1/" },
      clip,
      fetcher,
    );
    expect(result.documentId).toBe("d");
    expect(calls[0]?.url).toBe(
      `https://api.lydie.co/v1/workspaces/${connection.workspaceId}/inbox`,
    );
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer lyd_secret");
    expect(headers["Lydie-Version"]).toBeString();
    expect(JSON.parse(calls[0]?.init.body as string)).not.toHaveProperty("workspaceId");
  });

  it("sends `route` only to keep a clip in the inbox: older servers refuse it", async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetcher = async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(init?.body as string));
      return Response.json({ inboxId: "i", documentId: "d", created: true });
    };
    await capture(connection, clip, fetcher);
    await capture(connection, clip, fetcher, { useInbox: false });
    await capture(connection, clip, fetcher, { useInbox: true });
    expect(bodies.map((body) => ("route" in body ? body.route : "absent"))).toEqual([
      "absent",
      "absent",
      false,
    ]);
  });

  it("sends the page id it is given", () => {
    const pageId = "01973200-0000-7000-8000-0000000000aa";
    expect(captureInput("ws", clip, { pageId })).toMatchObject({ id: pageId });
    expect(captureInput("ws", clip)).not.toHaveProperty("id");
  });

  it("names where the clip went, the inbox when the server doesn't say", () => {
    const output = { inboxId: "i", documentId: "d", created: true };
    expect(landedIn({ ...output, destination: { id: "c", title: "Recipes" } })).toBe("Recipes");
    expect(landedIn({ ...output, destination: { id: "c", title: "" } })).toBe("Untitled");
    expect(landedIn(output)).toBe("Inbox");
    expect(landedIn({ ...output, destination: "Recipes" } as never)).toBe("Inbox");
  });

  it("explains a refused key", async () => {
    const fetcher = (async () =>
      Response.json(
        { error: { code: "forbidden", message: "no" } },
        { status: 403 },
      )) as unknown as typeof fetch;
    const error = await capture(connection, clip, fetcher).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CaptureError);
    expect((error as CaptureError).message).toContain("Add to the inbox and clip collections");
  });
});
