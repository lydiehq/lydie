import { afterEach, expect, test } from "bun:test";

import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import type { Backend, HostBridge } from "@lydie/plugin-api";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { SignInDialog } from "./SignInDialog.tsx";

afterEach(cleanup);

const SIGNED_OUT = { status: "signed-out" };

function show(account: Record<string, unknown>) {
  const info = { mode: "local", workspaceId: "w1", persistent: true };
  const backend = { info } as unknown as Backend;
  const closed: boolean[] = [];
  const host = {
    app: {
      backend,
      workspace: info,
      notify() {},
      services: {
        account: {
          scope: { kind: "local", workspaceId: null },
          state: { get: () => SIGNED_OUT, subscribe: () => () => {} },
          wanted: null,
          ...account,
        },
      },
    },
    contributions: { list: () => [], subscribe: () => () => {} },
    tabs: { get: () => null, subscribe: () => () => {}, setState() {} },
  } as unknown as HostBridge;
  render(
    <BackendProvider backend={backend}>
      <HostProvider host={host}>
        <SignInDialog close={() => closed.push(true)} props={null} />
      </HostProvider>
    </BackendProvider>,
  );
  return closed;
}

test("a second submit while signing in is refused", async () => {
  const calls: string[] = [];
  let fail!: (error: unknown) => void;
  show({
    signIn: () => {
      calls.push("sign-in");
      return new Promise((_resolve, reject) => (fail = reject));
    },
  });
  fireEvent.change(screen.getByRole("textbox", { name: /Email/ }), {
    target: { value: "a@example.com" },
  });
  const form = screen.getByRole("button", { name: "Sign in" }).closest("form")!;
  await act(async () => {
    fireEvent.submit(form);
    fireEvent.submit(form);
  });
  expect(calls).toEqual(["sign-in"]);
  await act(async () => fail(new Error("wrong password")));
  expect(screen.getByRole("alert")).toBeTruthy();
});

test("a cancelled Google sign-in shows no error when it gives up", async () => {
  let fail!: (error: unknown) => void;
  show({
    signInWith: () => new Promise((_resolve, reject) => (fail = reject)),
    cancelSignInWith: () => fail(new Error("cancelled")),
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
  });
  expect(screen.getByText("Continue in your browser…")).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getAllByRole("button", { name: "Cancel" })[0]!);
  });
  expect(screen.queryByText("Continue in your browser…")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});
