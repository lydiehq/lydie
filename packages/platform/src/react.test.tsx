import { describe, expect, it } from "bun:test";

import { renderToString } from "react-dom/server";

import { usePlatform } from "./react.tsx";

function Kind() {
  return <span>{usePlatform().capabilities.kind}</span>;
}

describe("PlatformProvider", () => {
  it("throws without a provider", () => {
    expect(() => renderToString(<Kind />)).toThrow(/PlatformProvider/);
  });
});
