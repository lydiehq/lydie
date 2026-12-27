import { afterEach, expect, test } from "bun:test";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { DeleteAccountDialog } from "./DeleteAccountDialog.tsx";
import { deleteAccountMessage } from "./format.ts";

afterEach(cleanup);

type Input = { password?: string; code?: string };

function show(options: { hasPassword?: boolean | null; twoFactor?: boolean; refuse?: string }) {
  const sent: Input[] = [];
  render(
    <DeleteAccountDialog
      email="ada@example.com"
      hasPassword={options.hasPassword ?? true}
      twoFactor={options.twoFactor ?? false}
      onDelete={async (input) => {
        sent.push(input);
        if (options.refuse) throw Object.assign(new Error("refused"), { code: options.refuse });
      }}
      close={() => {}}
    />,
  );
  return sent;
}

const button = () => screen.getByRole<HTMLButtonElement>("button", { name: "Delete account" });
const type = (label: RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

test("takes the password, and a code with two-step verification", async () => {
  const sent = show({ twoFactor: true });
  expect(button().disabled).toBe(true);
  type(/^Password/, "password1234");
  expect(button().disabled).toBe(true);
  type(/authenticator app/, "123 456");
  await act(async () => void fireEvent.click(button()));
  expect(sent).toEqual([{ password: "password1234", code: "123456" }]);
});

test("an account without a password confirms with a recent sign-in", async () => {
  const sent = show({ hasPassword: false });
  expect(screen.queryByLabelText(/^Password/)).toBeNull();
  expect(screen.getByText(/within 10 minutes of signing in/)).toBeTruthy();
  await act(async () => void fireEvent.click(button()));
  expect(sent).toEqual([{}]);
});

test("a refusal says what to do", async () => {
  show({ refuse: "invalid_password" });
  type(/^Password/, "wrong");
  await act(async () => void fireEvent.click(button()));
  expect(screen.getByRole("alert").textContent).toBe("That password is not right.");
});

test("every refusal has plain words", () => {
  const failure = (code: string, message = code) => Object.assign(new Error(message), { code });
  expect(deleteAccountMessage(failure("reauthenticate"))).toContain("sign in again");
  expect(deleteAccountMessage(failure("code_required"))).toContain("backup code");
  expect(
    deleteAccountMessage(failure("conflict", "You own a workspace with other members: “Acme”")),
  ).toBe(
    "You own a workspace with other members: “Acme”. Transfer ownership to another member, or delete the workspace, first.",
  );
});
