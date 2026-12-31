import { afterEach, expect, test } from "bun:test";

import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import type { Backend, HostBridge } from "@lydie/plugin-api";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { DeleteAccountDialog } from "./DeleteAccountDialog.tsx";
import { deleteAccountMessage } from "./format.ts";

afterEach(cleanup);

type Input = { password?: string; code?: string };

function show(options: { hasPassword?: boolean; twoFactor?: boolean; refuse?: string }) {
  const sent: Input[] = [];
  const state = {
    status: "signed-in",
    user: { id: "u1", email: "ada@example.com", twoFactorEnabled: options.twoFactor ?? false },
  };
  const info = { mode: "synced", workspaceId: "w1", persistent: true };
  const backend = { info } as unknown as Backend;
  const account = {
    state: { get: () => state, subscribe: () => () => {} },
    signInMethods: async () => (options.hasPassword === false ? ["apple"] : ["credential"]),
    twoFactor: { hasPassword: async () => options.hasPassword ?? true },
    deleteAccount: async (input: Input) => {
      sent.push(input);
      if (options.refuse) throw Object.assign(new Error("refused"), { code: options.refuse });
    },
  };
  const app = {
    backend,
    notify() {},
    // The person is sure.
    confirm: async () => true,
    historyScope: () => "default",
    services: { account },
  };
  const host = { app } as unknown as HostBridge;
  render(
    <BackendProvider backend={backend}>
      <HostProvider host={host}>
        <DeleteAccountDialog close={() => {}} />
      </HostProvider>
    </BackendProvider>,
  );
  return sent;
}

const button = () => screen.findByRole<HTMLButtonElement>("button", { name: "Delete account" });
const type = (label: RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

test("takes the password, and a code with two-step verification", async () => {
  const sent = show({ twoFactor: true });
  expect((await button()).disabled).toBe(true);
  type(/^Password/, "password1234");
  expect((await button()).disabled).toBe(true);
  type(/authenticator app/, "123 456");
  const press = await button();
  await act(async () => void fireEvent.click(press));
  expect(sent).toEqual([{ password: "password1234", code: "123456" }]);
});

test("an account without a password confirms with a recent sign-in", async () => {
  const sent = show({ hasPassword: false });
  await button();
  expect(screen.queryByLabelText(/^Password/)).toBeNull();
  expect(screen.getByText(/You sign in with Apple: this works within 10 minutes/)).toBeTruthy();
  const press = await button();
  await act(async () => void fireEvent.click(press));
  expect(sent).toEqual([{}]);
});

test("a refusal says what to do", async () => {
  show({ refuse: "invalid_password" });
  await button();
  type(/^Password/, "wrong");
  const press = await button();
  await act(async () => void fireEvent.click(press));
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
