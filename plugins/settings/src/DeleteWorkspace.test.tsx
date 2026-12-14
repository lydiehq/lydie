import { afterEach, expect, test } from "bun:test";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { DeleteWorkspaceDialog, nameMatches } from "./DeleteWorkspace.tsx";

afterEach(cleanup);

function show(onDelete: () => Promise<void>) {
  const closed: boolean[] = [];
  render(<DeleteWorkspaceDialog name="Acme" onDelete={onDelete} close={() => closed.push(true)} />);
  return closed;
}

const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: /Type “Acme”/ });
const button = () => screen.getByRole<HTMLButtonElement>("button", { name: "Delete workspace" });

test("the name typed must be the workspace's", () => {
  expect(nameMatches("Acme", "Acme")).toBe(true);
  expect(nameMatches(" Acme ", "Acme")).toBe(true);
  expect(nameMatches("acme", "Acme")).toBe(false);
  expect(nameMatches("", "")).toBe(false);
});

test("deletes only once the name is typed", async () => {
  const calls: string[] = [];
  show(async () => void calls.push("delete"));
  expect(button().disabled).toBe(true);
  fireEvent.change(field(), { target: { value: "Acm" } });
  expect(button().disabled).toBe(true);
  fireEvent.change(field(), { target: { value: "Acme" } });
  expect(button().disabled).toBe(false);
  await act(async () => void fireEvent.click(button()));
  expect(calls).toEqual(["delete"]);
});

test("says why when the server refuses", async () => {
  show(async () => {
    throw new Error("This needs one of these roles: owner");
  });
  fireEvent.change(field(), { target: { value: "Acme" } });
  await act(async () => void fireEvent.click(button()));
  expect(screen.getByRole("alert").textContent).toBe("This needs one of these roles: owner");
});
