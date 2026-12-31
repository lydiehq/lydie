import { afterEach, expect, test } from "bun:test";

import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import type { Backend, HostBridge } from "@lydie/plugin-api";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { SignInDialog } from "./SignInDialog.tsx";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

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
      activeTab: () => ({ path: "/trash" }),
      services: {
        account: {
          scope: { kind: "local", workspaceId: null },
          state: { get: () => SIGNED_OUT, subscribe: () => () => {} },
          wanted: null,
          signInProviders: async () => ["google", "apple"],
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
  fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "password1234" } });
  const form = screen.getByRole("button", { name: "Sign in" }).closest("form")!;
  await act(async () => {
    fireEvent.submit(form);
    fireEvent.submit(form);
  });
  expect(calls).toEqual(["sign-in"]);
  await act(async () => fail(new Error("wrong password")));
  expect(screen.getByRole("alert")).toBeTruthy();
});

const apple = () => screen.queryByRole("button", { name: "Continue with Apple" });

// The server's list, answered when the test says so: waiting for it inside `act` can hold back the
// update that is waited for.
function providers() {
  const { promise, resolve } = Promise.withResolvers<string[]>();
  return { signInProviders: () => promise, answer: resolve };
}

test("Apple's button is there only when the server offers Apple", async () => {
  const { signInProviders, answer } = providers();
  show({ signInProviders });
  expect(apple()).toBeNull();
  await act(async () => answer(["google", "apple"]));
  expect(apple()).toBeTruthy();
  cleanup();
  // Known from the last time: there from the start, also when the server cannot say.
  show({ signInProviders: async () => [] });
  expect(apple()).toBeTruthy();
  await act(async () => {});
  expect(apple()).toBeTruthy();
  cleanup();
  show({ signInProviders: async () => ["google"] });
  await act(async () => {});
  expect(apple()).toBeNull();
  cleanup();
  localStorage.clear();
  // An older server, or none.
  show({ signInProviders: async () => [] });
  await act(async () => {});
  expect(apple()).toBeNull();
  expect(screen.getByRole("button", { name: "Continue with Google" })).toBeTruthy();
});

test("Apple's button signs in with Apple, also where an account is made", async () => {
  const asked: unknown[] = [];
  const { signInProviders, answer } = providers();
  show({
    signInProviders,
    signInWith: (provider: string) => {
      asked.push(provider);
      return Promise.reject(Object.assign(new Error("Refused"), { code: "account_not_linked" }));
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create an account" }));
  // On the form for a new account the button takes the place kept for it.
  expect(apple()).toBeNull();
  await act(async () => answer(["google", "apple"]));
  await act(async () => fireEvent.click(apple()!));
  expect(asked).toEqual(["apple"]);
  expect(screen.getByRole("alert").textContent).toBe(
    "There is already a Lydie account with this email. Sign in the way you did before.",
  );
});

test("a server without Apple says so, and its button goes", async () => {
  const message = "Signing in this way is not available on this server. Sign in another way.";
  const { signInProviders, answer } = providers();
  show({
    signInProviders,
    signInWith: () => Promise.reject(Object.assign(new Error(message), { code: "unavailable" })),
  });
  await act(async () => answer(["google", "apple"]));
  await act(async () => fireEvent.click(apple()!));
  expect(screen.getByRole("alert").textContent).toBe(message);
  expect(screen.queryByRole("button", { name: "Continue with Apple" })).toBeNull();
  expect(screen.getByRole("button", { name: "Continue with Google" })).toBeTruthy();
});

test("a cancelled Google sign-in shows no error when it gives up", async () => {
  let fail!: (error: unknown) => void;
  show({
    signInWith: () => new Promise((_resolve, reject) => (fail = reject)),
    cancelSignInWith: () => fail(Object.assign(new Error("Cancelled"), { code: "cancelled" })),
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

test("a code is asked for after the password, and what was typed of a wrong one goes", async () => {
  const codes: unknown[] = [];
  const refuse = (code: string) => Promise.reject(Object.assign(new Error(code), { code }));
  show({
    signIn: () => refuse("two_factor_required"),
    verifySignIn: (input: unknown) => {
      codes.push(input);
      return refuse("INVALID_CODE");
    },
  });
  fireEvent.change(screen.getByRole("textbox", { name: /Email/ }), {
    target: { value: "a@example.com" },
  });
  fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "password1234" } });
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Sign in" })));
  const field = () => screen.getByLabelText<HTMLInputElement>(/^Code/);
  fireEvent.change(field(), { target: { value: " 123456 " } });
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Verify" })));
  expect(codes).toEqual([{ code: "123456", method: "app" }]);
  expect(screen.getByRole("alert").textContent).toContain("That code is not right.");
  expect(field().value).toBe("");
});
