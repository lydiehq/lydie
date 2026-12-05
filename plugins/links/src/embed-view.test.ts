import { describe, expect, it } from "bun:test";

import type { LiveRow } from "@lydie/plugin-api";

import { embedView, MAX_EMBED_DEPTH } from "./embed-view.ts";
import { savedResolution } from "./resolve.ts";

const whole = { heading: null, blockId: null };
const found = { state: "found", id: "b" } as const;
const host = (...within: string[]) => ({ within });

describe("embedView", () => {
  it("draws a whole page in an editor as a synced block, a section read-only", () => {
    expect(embedView(found, whole, host("a"))).toBe("synced");
    expect(embedView(found, { heading: "Part", blockId: null }, host("a"))).toBe("readonly");
    expect(embedView(found, { heading: null, blockId: "x1" }, host("a"))).toBe("readonly");
    // Without an editor around it (a preview, the mobile editor): read-only.
    expect(embedView(found, whole, undefined)).toBe("readonly");
  });

  it("never draws a page inside itself", () => {
    expect(embedView(found, whole, host("b"))).toBe("self");
    expect(embedView(found, whole, host("b", "c", "a"))).toBe("self");
    expect(embedView(found, { heading: "Part", blockId: null }, host("b"))).toBe("self");
  });

  it("stops drawing editors past the depth limit", () => {
    const deep = Array.from({ length: MAX_EMBED_DEPTH }, (_, i) => `p${i}`);
    expect(embedView(found, whole, host(...deep))).toBe("synced");
    expect(embedView(found, whole, host(...deep, "one more"))).toBe("readonly");
  });

  it("tells a page that is not readable here from one that does not exist", () => {
    expect(embedView({ state: "missing", elsewhere: "b" }, whole, host("a"))).toBe("unavailable");
    expect(embedView({ state: "missing" }, whole, host("a"))).toBe("missing");
    expect(embedView({ state: "loading" }, whole, host("a"))).toBe("loading");
  });
});

describe("savedResolution", () => {
  const link = (over: Partial<LiveRow<"doc.links">>): LiveRow<"doc.links"> => ({
    id: "l1",
    kind: "embed",
    syntax: "wikilink",
    targetRef: "Shared",
    targetHeading: null,
    targetBlockId: null,
    sourceBlockId: null,
    sourceProperty: null,
    target: null,
    ...over,
  });

  it("names the page a link resolves to when it is not live here", () => {
    expect(savedResolution([link({ targetId: "b" })], "Shared")).toEqual({
      id: null,
      elsewhere: "b",
    });
    expect(savedResolution([link({})], "Shared")).toEqual({ id: null });
    const target = { id: "b", title: "Shared", parentId: null, workspaceId: "w" };
    expect(savedResolution([link({ target })], "shared")).toEqual({ id: "b" });
    expect(savedResolution([link({})], "Other")).toBeNull();
  });
});
