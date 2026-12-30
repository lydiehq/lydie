import { createScreen } from "../screen.ts";
import type { LiveEntry, Screen } from "../screen.ts";
import type { AccountProvider, SignInAction, SignInEffect, SignInState } from "./contract.ts";
import { UPDATE } from "./workspaces.ts";

export type SignInFailure =
  { kind: "code-required" } | { kind: "start-over" | "no-apple" | "refused"; message: string };

export type SignInPorts = {
  outdated: LiveEntry<boolean>;
  // Of the account that was signed in here; empty when there was none.
  email: string;
  providers: readonly AccountProvider[];
  // Each resolves once this phone is on the account, to false when the person changed their mind.
  provider(provider: AccountProvider): Promise<boolean>;
  signIn(input: { email: string; password: string }): Promise<boolean>;
  verify(input: { code: string; method: "app" | "backup" }): Promise<boolean>;
  failure(error: unknown): SignInFailure;
};
export type SignInScreen = Screen<SignInState, SignInAction, SignInEffect>;

export function signInScreen(ports: SignInPorts): SignInScreen {
  const { outdated } = ports;
  return createScreen<SignInState, SignInAction, SignInEffect>(({ send, changed }) => {
    let step: SignInState["step"] = "password";
    let { providers } = ports;
    let pending: SignInState["pending"] = null;
    let error: string | null = null;

    const run = (kind: NonNullable<typeof pending>, attempt: () => Promise<boolean>) => {
      if (pending) return;
      pending = kind;
      error = null;
      changed();
      attempt()
        .then(
          (isIn) => {
            if (isIn) send({ type: "signedIn" });
          },
          (reason: unknown) => {
            const failure = ports.failure(reason);
            send({ type: "clearCode" });
            if (failure.kind === "code-required") {
              step = "code";
              return;
            }
            if (failure.kind === "no-apple") providers = providers.filter((p) => p !== "apple");
            if (failure.kind === "start-over") step = "password";
            error = failure.message;
          },
        )
        .finally(() => {
          pending = null;
          changed();
        });
    };

    return {
      state: () => ({
        step,
        email: ports.email,
        providers: step === "password" ? [...providers] : [],
        note:
          step === "password"
            ? null
            : step === "code"
              ? "Enter the code from your authenticator app."
              : "Enter one of your backup codes.",
        pending,
        other:
          step === "password"
            ? null
            : step === "code"
              ? "Use a backup code"
              : "Use the authenticator app",
        error,
        update: outdated.getSnapshot() && step === "password" ? UPDATE : null,
      }),
      dispatch(action) {
        switch (action.type) {
          case "useProvider":
            if (step !== "password" || !providers.includes(action.provider)) return;
            run(action.provider, () => ports.provider(action.provider));
            return;
          case "signIn": {
            const { password } = action;
            const email = action.email.trim();
            if (step === "password" && email && password)
              run("form", () => ports.signIn({ email, password }));
            return;
          }
          case "verify": {
            const { code } = action;
            if (step === "password" || !code.trim()) return;
            const method = step === "code" ? "app" : "backup";
            run("form", () => ports.verify({ code, method }));
            return;
          }
          case "useOther":
            if (pending || step === "password") return;
            step = step === "code" ? "backupCode" : "code";
            error = null;
            send({ type: "clearCode" });
            changed();
            return;
          case "update":
            if (outdated.getSnapshot() && step === "password") send({ type: "openStore" });
        }
      },
      connect: () => outdated.subscribe(changed),
    };
  });
}
