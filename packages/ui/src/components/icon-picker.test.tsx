import { afterAll, afterEach, beforeAll, describe, expect, it, mock } from "bun:test";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { loadEmoji } from "../emoji/emoji";
import { loadIconSet, loadSetIcon } from "../icon-sets/icon-sets";
import { DOODLE_COLORS } from "../identity/doodles";
import { IconPicker } from "../index";

// happy-dom lays nothing out: without a size the virtualized list would render no cells. Every cell
// in view renders, so the list gets its height in the picker, not more.
const sized = ["clientWidth", "clientHeight"] as const;
const before = sized.map((key) => Object.getOwnPropertyDescriptor(HTMLElement.prototype, key));
beforeAll(async () => {
  // Loaded up front, so the picker finds them at once instead of after a wait that a slow runner
  // outlasts.
  await Promise.all([
    loadEmoji(),
    loadIconSet("mingcute"),
    loadSetIcon("mingcute", "archive"),
    loadSetIcon("mingcute", "rocket"),
  ]);
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get: () => 304,
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get: () => 300,
  });
});
afterAll(() => {
  sized.forEach((key, i) => {
    const descriptor = before[i];
    if (descriptor) Object.defineProperty(HTMLElement.prototype, key, descriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, key);
  });
});
afterEach(() => cleanup());

// Typed as a person would: React Aria's Autocomplete moves to the first match only for typing
// (`beforeinput` with `insertText`), not for a value set some other way.
function type(input: HTMLElement, text: string) {
  input.dispatchEvent(
    new InputEvent("beforeinput", { inputType: "insertText", data: text, bubbles: true }),
  );
  fireEvent.change(input, { target: { value: text } });
}

// The emoji and the set's names and drawings are loaded (above); their promises still resolve after
// the render.
const settle = () => act(async () => {});

describe("IconPicker", () => {
  it("opens on the set's icons, suggested then by category", async () => {
    render(<IconPicker onPick={mock()} suggestedIcons={["rocket", "no-such-icon"]} />);
    await settle();
    expect(screen.getByRole("tab", { name: "Icons" }).getAttribute("aria-selected")).toBe("true");
    const headers = screen.getAllByRole("presentation").map((el) => el.textContent);
    expect(headers.indexOf("Suggested")).toBeLessThan(headers.indexOf("Files"));
    expect(screen.getAllByRole("option")[0]?.getAttribute("aria-label")).toBe("Rocket");
  });

  it("picks a set's icon in the chosen colour", async () => {
    const onPick = mock();
    render(<IconPicker onPick={onPick} />);
    await settle();
    fireEvent.click(screen.getByRole("option", { name: "Archive" }));
    expect(onPick).toHaveBeenLastCalledWith("mingcute:archive");
    fireEvent.click(screen.getByRole("radio", { name: "Colour blue" }));
    await settle();
    // The grid shows the colour chosen, not the one it opened with.
    const drawn = document.querySelector("svg[data-icon=archive]");
    expect(drawn?.getAttribute("class")).toContain(DOODLE_COLORS.blue);
    expect(drawn?.innerHTML).toContain("<path");
    fireEvent.click(screen.getByRole("option", { name: "Archive" }));
    expect(onPick).toHaveBeenLastCalledWith("mingcute:archive:blue");
  });

  it("keeps the doodles on their own tab", async () => {
    const onPick = mock();
    render(<IconPicker onPick={onPick} />);
    await settle();
    fireEvent.click(screen.getByRole("tab", { name: "Doodles" }));
    fireEvent.click(screen.getByRole("option", { name: "Star" }));
    expect(onPick).toHaveBeenLastCalledWith("doodle:star");
    fireEvent.click(screen.getByRole("radio", { name: "Colour blue" }));
    fireEvent.click(screen.getByRole("option", { name: "Star" }));
    expect(onPick).toHaveBeenLastCalledWith("doodle:star:blue");
  });

  it("opens on the emoji tab when the icon is an emoji", async () => {
    render(<IconPicker value="🚀" onPick={mock()} />);
    await settle();
    expect(screen.getByRole("tab", { name: "Emoji" }).getAttribute("aria-selected")).toBe("true");
  });

  it("opens on the doodle that is the icon, in its colour, and recolours it", async () => {
    const onRecolor = mock();
    render(<IconPicker value="doodle:star:blue" onPick={mock()} onRecolor={onRecolor} />);
    await settle();
    expect((screen.getByRole("radio", { name: "Colour blue" }) as HTMLInputElement).checked).toBe(
      true,
    );
    expect(screen.getByRole("option", { name: "Star" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "Colour red" }));
    expect(onRecolor).toHaveBeenCalledWith("doodle:star:red");
  });

  it("opens on the set's icon that is the icon and recolours it", async () => {
    const onRecolor = mock();
    render(<IconPicker value="mingcute:archive:green" onPick={mock()} onRecolor={onRecolor} />);
    await settle();
    expect(screen.getByRole("tab", { name: "Icons" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("option", { name: "Archive" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("radio", { name: "Colour pink" }));
    expect(onRecolor).toHaveBeenLastCalledWith("mingcute:archive:pink");
  });

  it("searches icons, emoji and doodles; Enter takes the first match, never the text typed", async () => {
    const onPick = mock();
    render(<IconPicker value="🚀" onPick={onPick} />);
    await settle();
    const search = screen.getByRole("searchbox", { name: "Search icons" });
    act(() => search.focus());
    type(search, "zzzz");
    await settle();
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onPick).not.toHaveBeenCalled();
    expect(screen.getByText("No icon, emoji or doodle matches.")).toBeTruthy();
    type(search, "rocket");
    await settle();
    // Every kind, the open tab's first.
    const options = screen.getAllByRole("option");
    expect(options[0]?.getAttribute("aria-label")).toBe("rocket");
    expect(document.querySelector("svg[data-icon=rocket]")).toBeTruthy();
    expect(document.querySelector("svg[data-doodle=rocket]")).toBeTruthy();
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenLastCalledWith("🚀");
  });

  it("Escape is left to the popover once the search is empty", async () => {
    const outside = mock();
    render(
      // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- stands in for the popover
      <div onKeyDown={(event) => event.key === "Escape" && outside()}>
        <IconPicker onPick={mock()} />
      </div>,
    );
    await settle();
    const search = screen.getByRole("searchbox", { name: "Search icons" });
    fireEvent.change(search, { target: { value: "star" } });
    fireEvent.keyDown(search, { key: "Escape" });
    expect((search as HTMLInputElement).value).toBe("");
    expect(outside).not.toHaveBeenCalled();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(outside).toHaveBeenCalledTimes(1);
  });
});
