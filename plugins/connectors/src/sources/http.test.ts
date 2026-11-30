import { describe, expect, test } from "bun:test";

import { context } from "./fixtures/index.ts";
import {
  getJson,
  getText,
  htmlEntities,
  isoDate,
  joinBlocks,
  posterMarkdown,
  SourceError,
} from "./http.ts";

describe("getText and getJson", () => {
  test("say what went wrong at the source, per status", async () => {
    const { ctx } = context({ "https://a/404": 404, "https://a/429": 429, "https://a/503": 503 });
    await expect(getText(ctx, "https://a/404", "Thing")).rejects.toThrow(
      "Thing has nothing at that address.",
    );
    await expect(getText(ctx, "https://a/429", "Thing")).rejects.toThrow(/slow down/);
    await expect(getText(ctx, "https://a/503", "Thing")).rejects.toThrow("(503)");
  });

  test("a failed request is a SourceError, unless the request was aborted", async () => {
    const offline = context({ "https://a": new TypeError("Failed to fetch") });
    await expect(getText(offline.ctx, "https://a", "Thing")).rejects.toThrow(
      /Could not reach Thing/,
    );
    const controller = new AbortController();
    controller.abort();
    const aborted = context(
      { "https://a": new DOMException("aborted", "AbortError") },
      controller.signal,
    );
    const error = await getText(aborted.ctx, "https://a", "Thing").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DOMException);
    expect(error).not.toBeInstanceOf(SourceError);
  });

  test("malformed or truncated JSON, or an HTML error page, is a SourceError", async () => {
    const { ctx } = context({
      "https://a/truncated": '{"docs":[{"key":"/works/OL1W","tit',
      "https://a/html": "<!DOCTYPE html><html><body>503 Service Unavailable</body></html>",
      "https://a/empty": "",
      "https://a/ok": '{"docs":[]}',
    });
    for (const url of ["https://a/truncated", "https://a/html", "https://a/empty"]) {
      await expect(getJson(ctx, url, "Open Library")).rejects.toThrow(
        new SourceError("Open Library sent something that is not JSON."),
      );
    }
    expect(await getJson(ctx, "https://a/ok", "Open Library")).toEqual({ docs: [] });
  });
});

describe("helpers", () => {
  test("isoDate reads ISO and RSS dates, null for anything else", () => {
    expect(isoDate("2026-11-27")).toBe("2026-11-27");
    expect(isoDate("2026-11-10T09:00:00+13:00")).toBe("2026-11-10");
    expect(isoDate("Sat, 28 Nov 2026 16:01:09 GMT")).toBe("2026-11-28");
    expect(isoDate("  2026-01-02  ")).toBe("2026-01-02");
    expect(isoDate("not a date")).toBeNull();
    expect(isoDate("")).toBeNull();
    expect(isoDate(null)).toBeNull();
  });

  test("htmlEntities decodes the named entities feeds leave behind, and only those", () => {
    expect(htmlEntities("It&rsquo;s&nbsp;here &mdash; &hellip; &EURO;5")).toBe("It’s here — … €5");
    expect(htmlEntities("&unknown; & &amp")).toBe("&unknown; & &amp");
  });

  test("posterMarkdown and joinBlocks", () => {
    expect(posterMarkdown("https://img/x.jpg", "[Rec] 2")).toBe("![Rec 2](https://img/x.jpg)");
    expect(posterMarkdown(null, "X")).toBe("");
    expect(posterMarkdown("http://img/x.jpg", "X")).toBe("");
    expect(posterMarkdown("https://img/x).jpg", "X")).toBe("");
    expect(posterMarkdown("https://img/x.jpg", "<b>A_\nB</b>")).toBe(
      "![\\<b\\>A\\_ B\\</b\\>](https://img/x.jpg)",
    );
    expect(joinBlocks("a", "", null, "  ", undefined, "b")).toBe("a\n\nb");
  });
});
