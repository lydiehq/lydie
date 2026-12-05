import { describe, expect, it } from "bun:test";

import { decodeClipperKey, encodeClipperKey } from "./clipper-key.ts";

const connection = {
  apiUrl: "https://api.lydie.co",
  workspaceId: "01a1d739-c692-22f5-eb34-f86b647e6e9d",
  token: "lyd_secret",
};

describe("clipper keys", () => {
  it("round-trip, surrounding space and all", () => {
    const key = encodeClipperKey(connection);
    expect(key).toMatch(/^lydie-clip:[A-Za-z0-9_-]+$/);
    expect(decodeClipperKey(`  ${key}\n`)).toEqual(connection);
    expect(decodeClipperKey(encodeClipperKey({ ...connection, token: "tøken" }))?.token).toBe(
      "tøken",
    );
  });

  it("refuses anything else", () => {
    expect(decodeClipperKey("lyd_secret")).toBeNull();
    expect(decodeClipperKey("lydie-clip:not-base64!")).toBeNull();
    expect(decodeClipperKey(encodeClipperKey({ ...connection, apiUrl: "ftp://x" }))).toBeNull();
    expect(decodeClipperKey(encodeClipperKey({ ...connection, token: "" }))).toBeNull();
    const v2 = `lydie-clip:${btoa(JSON.stringify({ v: 2, ...connection }))}`;
    expect(decodeClipperKey(v2)).toBeNull();
  });
});
