import { describe, expect, mock, test } from "bun:test";

import type { SuggestionKeyDownProps, SuggestionProps } from "@tiptap/suggestion";

import { createSuggestionStore } from "./suggestion-store";

type Item = { id: string };

function setup() {
  const store = createSuggestionStore<Item>();
  const renderer = store.render();
  const command = mock((_item: Item) => {});
  const props = (query: string, items: Item[], loading: boolean) =>
    ({ query, items, loading, command, clientRect: null }) as unknown as SuggestionProps<
      Item,
      Item
    >;
  const key = (key: string) =>
    renderer.onKeyDown?.({
      event: new KeyboardEvent("keydown", { key }),
    } as SuggestionKeyDownProps) ?? false;
  return { store, renderer, command, props, key };
}

const a = { id: "a" };
const b = { id: "b" };

describe("createSuggestionStore", () => {
  test("keeps the last results on screen while the next ones load", () => {
    const { store, renderer, props } = setup();
    renderer.onStart?.(props("", [], true));
    expect(store.getSnapshot()).toMatchObject({ kind: "open", phase: "loading", items: [] });
    renderer.onUpdate?.(props("", [a, b], false));
    renderer.onUpdate?.(props("x", [], true));
    expect(store.getSnapshot()).toMatchObject({ phase: "loading", items: [a, b], query: "x" });
    renderer.onUpdate?.(props("x", [b], false));
    expect(store.getSnapshot()).toMatchObject({ phase: "ready", items: [b] });
  });

  test("Enter while loading stays in the menu and takes the first result when it arrives", () => {
    const { renderer, command, props, key } = setup();
    renderer.onStart?.(props("me", [], true));
    expect(key("Enter")).toBe(true);
    expect(command).not.toHaveBeenCalled();
    renderer.onUpdate?.(props("me", [b, a], false));
    expect(command).toHaveBeenCalledTimes(1);
    expect(command).toHaveBeenCalledWith(b);
  });

  test("Enter while loading picks nothing when no results come", () => {
    const { renderer, command, props, key } = setup();
    renderer.onStart?.(props("zz", [], true));
    key("Enter");
    renderer.onUpdate?.(props("zz", [], false));
    expect(command).not.toHaveBeenCalled();
    expect(key("Enter")).toBe(false);
  });

  test("Enter picks the highlighted result once loaded", () => {
    const { renderer, command, props, key } = setup();
    renderer.onStart?.(props("", [a, b], false));
    expect(key("ArrowDown")).toBe(true);
    expect(key("Enter")).toBe(true);
    expect(command).toHaveBeenCalledWith(b);
  });

  test("leaves Escape to TipTap, which closes the menu", () => {
    const { store, renderer, props, key } = setup();
    renderer.onStart?.(props("", [a], false));
    expect(key("Escape")).toBe(false);
    renderer.onExit?.(props("", [a], false));
    expect(store.getSnapshot()).toEqual({ kind: "closed" });
  });
});
