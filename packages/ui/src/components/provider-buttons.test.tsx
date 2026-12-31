import { afterEach, expect, test } from "bun:test";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ProviderButtons } from "./ProviderButtons";

type Answer = ("google" | "apple")[];
const KEY = "lydie:offers-apple";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function open() {
  const { promise, resolve } = Promise.withResolvers<Answer>();
  render(
    <form>
      <ProviderButtons ask={() => promise} onPress={() => {}} />
      {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- as the sign-in dialog does */}
      <input aria-label="Email" autoFocus />
    </form>,
  );
  return (answer: Answer) => act(async () => resolve(answer));
}

const below = () =>
  screen.queryByRole("button", { name: "Continue with Apple" })
    ? "apple"
    : screen.queryByTestId("apple-room")
      ? "room"
      : "nothing";
const type = () =>
  fireEvent.input(screen.getByRole("textbox", { name: "Email" }), { target: { value: "m" } });

test("a first visit where Apple is not offered closes its place, unless the person has begun", async () => {
  for (const none of [[], ["google"]] as Answer[]) {
    localStorage.clear();
    const answer = open();
    expect(below()).toBe("room");
    await answer(none);
    expect(below()).toBe("nothing");
    cleanup();

    localStorage.clear();
    const late = open();
    type();
    await late(none);
    expect(below()).toBe("room");
    cleanup();
    // The next visit starts without it.
    open();
    expect(below()).toBe("nothing");
    cleanup();
  }
});

test("Apple's button comes where none was expected, unless the person has begun", async () => {
  localStorage.setItem(KEY, "false");
  await open()(["google", "apple"]);
  expect(below()).toBe("apple");
  cleanup();

  localStorage.setItem(KEY, "false");
  const late = open();
  fireEvent.pointerDown(screen.getByRole("textbox", { name: "Email" }));
  await late(["google", "apple"]);
  expect(below()).toBe("nothing");
  cleanup();
  open();
  expect(below()).toBe("apple");
});

test("a button the server takes back leaves its place to whoever has begun", async () => {
  localStorage.setItem(KEY, "true");
  await open()(["google"]);
  expect(below()).toBe("nothing");
  cleanup();

  localStorage.setItem(KEY, "true");
  const late = open();
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Email" }), { key: "Tab" });
  await late(["google"]);
  expect(below()).toBe("room");
});
