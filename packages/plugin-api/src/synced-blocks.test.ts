import { describe, expect, it } from "bun:test";

import type { Editor, JSONContent } from "@lydie/editor";

import type { AppApi } from "./plugin.ts";
import { syncedBlockClipboard, syncedContent } from "./synced-blocks.ts";

const p = (text: string): JSONContent => ({ type: "paragraph", content: [{ type: "text", text }] });

const app = {
  editor: {
    fromMarkdown: (markdown: string) => ({
      content: { type: "doc", content: markdown ? markdown.split("\n\n").map(p) : [] },
      source: null,
    }),
  },
} as unknown as AppApi;

describe("syncedContent (Unsync)", () => {
  it("takes the open editor's blocks, else the page's Markdown", () => {
    const editor = {
      isDestroyed: false,
      getJSON: () => ({ type: "doc", content: [p("live")] }),
    } as unknown as Editor;
    expect(syncedContent(app, { editor, markdown: "stored" })).toEqual([p("live")]);
    expect(syncedContent(app, { editor: null, markdown: "one\n\ntwo" })).toEqual([
      p("one"),
      p("two"),
    ]);
    const gone = {
      isDestroyed: true,
      getJSON: () => ({ type: "doc", content: [p("live")] }),
    } as unknown as Editor;
    expect(syncedContent(app, { editor: gone, markdown: "stored" })).toEqual([p("stored")]);
  });

  it("leaves an empty line for an empty block, so the embed is not just removed", () => {
    expect(syncedContent(app, { markdown: "" })).toEqual([{ type: "paragraph" }]);
  });
});

describe("syncedBlockClipboard", () => {
  it("is the embed as the editor reads it from HTML, and as Markdown", () => {
    expect(syncedBlockClipboard('Plans/Q1 "draft" <a> & b')).toEqual({
      html: '<div data-type="embed" data-target="Plans/Q1 &quot;draft&quot; &lt;a> &amp; b"></div>',
      text: '![[Plans/Q1 "draft" <a> & b]]',
    });
  });
});
