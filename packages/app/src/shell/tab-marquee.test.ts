import { afterEach, describe, expect, test } from "bun:test";

import { cutShort, marqueeDistance } from "./tab-marquee.ts";

afterEach(() => {
  document.body.replaceChildren();
});

function sized(el: HTMLElement, scrollWidth: number, clientWidth: number) {
  Object.defineProperty(el, "scrollWidth", { value: scrollWidth });
  Object.defineProperty(el, "clientWidth", { value: clientWidth });
  el.style.overflow = "hidden";
}

describe("a tab's title marquee", () => {
  test("runs until the title's end is clear of the close button's fade", () => {
    expect(marqueeDistance(180, 100, 20)).toBe(122);
    expect(marqueeDistance(100, 100, 0)).toBe(22);
  });

  test("moves the innermost element that is cut short, not the label around it", () => {
    const label = document.createElement("span");
    const wrap = document.createElement("span");
    const title = document.createElement("span");
    const icon = document.createElement("span");
    wrap.append(icon, title);
    label.append(wrap);
    document.body.append(label);
    sized(wrap, 180, 100);
    sized(title, 160, 80);
    sized(icon, 16, 16);
    expect(cutShort(label)).toBe(title);
  });

  test("leaves a title that fits alone", () => {
    const label = document.createElement("span");
    const title = document.createElement("span");
    label.append(title);
    document.body.append(label);
    sized(title, 80, 80);
    expect(cutShort(label)).toBeNull();
  });
});
