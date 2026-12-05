import { afterEach, beforeEach, expect, test } from "bun:test";

import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";

import { useAutosize } from "./autosize";

// happy-dom has no layout: the field's text takes 100px of lines per 100px it is short of 400px.
let width = 400;
const observers = new Set<ResizeObserver>();
const callbacks = new Map<ResizeObserver, ResizeObserverCallback>();
const realObserver = globalThis.ResizeObserver;

class FakeResizeObserver {
  constructor(callback: ResizeObserverCallback) {
    callbacks.set(this as unknown as ResizeObserver, callback);
  }
  observe() {
    observers.add(this as unknown as ResizeObserver);
  }
  unobserve() {}
  disconnect() {
    observers.delete(this as unknown as ResizeObserver);
  }
}

function resize(next: number) {
  width = next;
  for (const observer of observers) callbacks.get(observer)?.([], observer);
}

beforeEach(() => {
  width = 400;
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
  for (const [key, height] of [
    ["offsetWidth", () => width],
    ["offsetHeight", () => 0],
    ["clientHeight", () => 0],
    ["scrollHeight", () => 40 + Math.max(0, 400 - width)],
  ] as const) {
    Object.defineProperty(HTMLTextAreaElement.prototype, key, { configurable: true, get: height });
  }
});

afterEach(() => {
  cleanup();
  globalThis.ResizeObserver = realObserver;
  for (const key of ["offsetWidth", "offsetHeight", "clientHeight", "scrollHeight"]) {
    delete (HTMLTextAreaElement.prototype as unknown as Record<string, unknown>)[key];
  }
});

function Field({ value, max }: { value: string; max?: number }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useAutosize(ref, value, max);
  return <textarea ref={ref} aria-label="Field" rows={1} value={value} readOnly />;
}

test("fits the text, and again when the width changes", () => {
  width = 100;
  const { getByLabelText } = render(<Field value="A title of several words" />);
  const field = getByLabelText("Field") as HTMLTextAreaElement;
  expect(field.style.height).toBe("340px");

  act(() => resize(400));
  expect(field.style.height).toBe("40px");

  act(() => resize(300));
  expect(field.style.height).toBe("140px");
});

test("a resize that keeps the width leaves the height alone", () => {
  const { getByLabelText } = render(<Field value="Title" />);
  const field = getByLabelText("Field") as HTMLTextAreaElement;
  field.style.height = "12px";
  act(() => resize(400));
  expect(field.style.height).toBe("12px");
});

test("stops at max and scrolls past it", () => {
  width = 100;
  const { getByLabelText } = render(<Field value="Text" max={240} />);
  const field = getByLabelText("Field") as HTMLTextAreaElement;
  expect(field.style.height).toBe("240px");
  expect(field.style.overflowY).toBe("auto");

  act(() => resize(400));
  expect(field.style.height).toBe("40px");
  expect(field.style.overflowY).toBe("hidden");
});
