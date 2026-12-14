import { describe, expect, it } from "bun:test";

import { renderToString } from "react-dom/server";

import { usePlatform } from "./react.tsx";

function Os() {
  return <span>{usePlatform().capabilities.os}</span>;
}

describe("PlatformProvider", () => {
  it("throws without a provider", () => {
    expect(() => renderToString(<Os />)).toThrow(/PlatformProvider/);
  });
});
