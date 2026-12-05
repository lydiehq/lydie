import { afterEach, describe, expect, it, mock } from "bun:test";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ColorMenu } from "./ColorMenu";
import type { ColorMenuOption } from "./types";

afterEach(() => cleanup());

const NAMES = [null, "gray", "red"] as const;
const options = (kind: "text" | "background", active: string | null): ColorMenuOption[] =>
  NAMES.map((color) => ({
    id: `${kind}-${color ?? "default"}`,
    kind,
    color,
    label: `${color ?? "default"} ${kind}`,
    isActive: color === active,
  }));

function open() {
  const trigger = screen.getByRole("button", { name: "Colour" });
  act(() => {
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.keyUp(trigger, { key: "Enter" });
  });
  return screen.getByRole("menu", { name: "Colour" });
}

describe("ColorMenu", () => {
  it("lists text and background colours in two groups, the current ones checked", () => {
    render(
      <ColorMenu
        text={options("text", "red")}
        background={options("background", null)}
        onSelect={() => {}}
      />,
    );
    const menu = open();
    const groups = Array.from(menu.querySelectorAll('[role="group"]'));
    const title = (group: Element) =>
      document.getElementById(group.getAttribute("aria-labelledby") ?? "")?.textContent;
    expect(groups.map(title)).toEqual(["Text colour", "Background colour"]);
    const checked = screen
      .getAllByRole("menuitemradio")
      .filter((item) => item.getAttribute("aria-checked") === "true")
      .map((item) => item.textContent);
    expect(checked).toEqual(["Ared text", "Adefault background"]);
  });

  it("picks a colour from the keyboard and offers the last used one", () => {
    const onSelect = mock((_option: ColorMenuOption) => {});
    const lastUsed = options("background", null)[2]!;
    render(
      <ColorMenu
        text={options("text", null)}
        background={options("background", null)}
        lastUsed={lastUsed}
        onSelect={onSelect}
      />,
    );
    const menu = open();
    expect(menu.querySelector('[role="group"]')?.textContent).toContain("Last used");
    const gray = screen.getByRole("menuitemradio", { name: "gray text" });
    act(() => {
      fireEvent.keyDown(gray, { key: "Enter" });
      fireEvent.keyUp(gray, { key: "Enter" });
    });
    expect(onSelect.mock.calls.map(([option]) => option.id)).toEqual(["text-gray"]);
    open();
    const last = screen.getByRole("menuitem", { name: "red background" });
    act(() => {
      fireEvent.keyDown(last, { key: "Enter" });
      fireEvent.keyUp(last, { key: "Enter" });
    });
    expect(onSelect.mock.calls.map(([option]) => option.id)).toEqual([
      "text-gray",
      "background-red",
    ]);
  });
});
