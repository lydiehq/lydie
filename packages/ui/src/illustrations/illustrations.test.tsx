import { afterEach, describe, expect, it } from "bun:test";

import { cleanup, render } from "@testing-library/react";

import * as illustrations from "./illustrations";
import * as views from "./views";

afterEach(() => cleanup());

describe("illustrations", () => {
  it("every drawing is a hidden svg with a usable viewBox", () => {
    for (const [name, Drawing] of [...Object.entries(illustrations), ...Object.entries(views)]) {
      const { container, unmount } = render(<Drawing size="sm" />);
      const svg = container.querySelector("svg");
      expect({ name, hidden: svg?.getAttribute("aria-hidden") }).toEqual({ name, hidden: "true" });
      const box = svg?.getAttribute("viewBox")?.split(" ").map(Number) ?? [];
      expect({ name, box: box.length === 4 && box.every(Number.isFinite) }).toEqual({
        name,
        box: true,
      });
      unmount();
    }
  });
});
