import { useApp } from "@lydie/plugin-api";
import { useAccount } from "@lydie/plugin-api/hosted";
import { Button, Dialog, GoogleIcon, Heading, Modal, TextField } from "@lydie/plugin-api/ui";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";

import { continueAfterSignIn } from "./after-sign-in.ts";
import {
  authMessage,
  errorMessage,
  failureOf,
  providerMessage,
  RESET_SENT,
  TWO_FACTOR_REQUIRED,
  twoFactorMessage,
} from "./format.ts";

export type SignInProps = {
  mode?: "sign-in" | "sign-up";
  // "handoff": the caller wants this window's workspace in the cloud. Where the window goes once
  // signed in is decided in `after-sign-in.ts`.
  then?: "handoff" | null;
  email?: string;
  reason?: string;
  // A provider sign-in that came back with this error code.
  error?: string;
};

type Screen =
  | { kind: "credentials"; mode: "sign-in" | "sign-up" }
  // `sent`: the reset link was asked for (the answer is the same whether or not there is an account).
  | { kind: "forgot"; sent: boolean }
  // The password was right and the account asks for a code too.
  | { kind: "code"; method: "app" | "backup" };

// What is on its way, one thing at a time. "google": on desktop, the browser is open on Google and
// the dialog waits for it.
type Pending = "google" | "password" | "reset" | "verify";

export function SignInDialog({ close, props }: { close: () => void; props: unknown }) {
  const app = useApp();
  const { api, state } = useAccount();
  const options = (props ?? {}) as SignInProps;
  const [screen, setScreen] = useState<Screen>({
    kind: "credentials",
    mode: options.mode ?? "sign-in",
  });
  const [email, setEmail] = useState(
    options.email ?? (state.status === "expired" ? state.user.email : ""),
  );
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  // Numbers each start; a result applies only while its run is still the current one (a
  // cancelled Google wait, a closed dialog).
  const run = useRef<{ id: number; pending: boolean }>({ id: 0, pending: false });
  const [error, setError] = useState<string | null>(
    options.error ? providerMessage(options.error) : null,
  );
  const [code, setCode] = useState("");
  useEffect(
    () => () => {
      run.current = { id: run.current.id + 1, pending: false };
    },
    [],
  );

  if (!api) return null;

  const begin = (kind: Pending): number | null => {
    if (run.current.pending) return null;
    run.current = { id: run.current.id + 1, pending: true };
    setPending(kind);
    setError(null);
    return run.current.id;
  };
  // False when the run was cancelled or replaced: its result is dropped.
  const end = (id: number): boolean => {
    if (run.current.id !== id) return false;
    run.current = { id, pending: false };
    setPending(null);
    return true;
  };
  const cancel = () => {
    run.current = { id: run.current.id + 1, pending: false };
    setPending(null);
  };

  // The dialog closes first, so nothing after that may fail onto it: `continueAfterSignIn` reports
  // its own failures, and a hosted window that does not open says so in a toast.
  const signedIn = async (id: number, how: "sign-in" | "sign-up") => {
    if (run.current.id !== id) return;
    cancel();
    close();
    // A hosted window opened without a session: now it can open what it was meant to.
    if (api.wanted) {
      const wanted = api.wanted;
      await api.openScope(wanted).catch((error: unknown) =>
        app.notify({
          kind: "error",
          title: "Signed in, but the workspace did not open",
          description: errorMessage(error),
          action: { label: "Try again", onPress: () => void api.openScope(wanted) },
        }),
      );
      return;
    }
    await continueAfterSignIn(app, api, { then: options.then ?? null, how });
  };

  const google = async () => {
    const id = begin("google");
    if (id === null) return;
    // The web app leaves the page here and finishes when it comes back.
    const failed = await failureOf(
      api.signInWith("google", { then: options.then ?? null }).then(() => signedIn(id, "sign-in")),
    );
    if (end(id) && failed) setError(providerMessage(failed.error));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (screen.kind !== "credentials") return;
    const how = screen.mode;
    const id = begin("password");
    if (id === null) return;
    const credentials = { email: email.trim(), password };
    const account =
      how === "sign-up"
        ? api.signUp({ ...credentials, ...(name.trim() ? { name: name.trim() } : {}) })
        : api.signIn(credentials);
    const failed = await failureOf(account.then(() => signedIn(id, how)));
    if (!end(id) || !failed) return;
    if ((failed.error as { code?: string } | null)?.code === TWO_FACTOR_REQUIRED) {
      setPassword("");
      setScreen({ kind: "code", method: "app" });
    } else {
      setError(authMessage(failed.error, how));
    }
  };

  const requestReset = async (event: FormEvent) => {
    event.preventDefault();
    const id = begin("reset");
    if (id === null) return;
    const failed = await failureOf(api.requestPasswordReset(email.trim()));
    if (!end(id)) return;
    if (failed) setError(errorMessage(failed.error));
    else setScreen({ kind: "forgot", sent: true });
  };

  const show = (next: Screen) => {
    setScreen(next);
    setError(null);
  };

  const verify = async (event: FormEvent) => {
    event.preventDefault();
    if (screen.kind !== "code") return;
    const id = begin("verify");
    if (id === null) return;
    const failed = await failureOf(
      api
        .verifySignIn({ code: code.trim(), method: screen.method })
        .then(() => signedIn(id, "sign-in")),
    );
    if (!end(id) || !failed) return;
    const failure = ((failed.error as { code?: string } | null)?.code ?? "").toUpperCase();
    // The pending sign-in is gone: start again from the password.
    if (/EXPIRED|TOO_MANY_ATTEMPTS|TWO_FACTOR_COOKIE/.test(failure)) {
      setScreen({ kind: "credentials", mode: "sign-in" });
      setCode("");
    }
    setError(twoFactorMessage(failed.error));
  };

  if (screen.kind === "code") {
    const backup = screen.method === "backup";
    return (
      <Modal isOpen isDismissable onOpenChange={(open) => !open && close()} size="sm">
        <Dialog aria-label="Two-step verification" className="p-5">
          <form onSubmit={(event) => void verify(event)} className="flex flex-col gap-3">
            <Heading slot="title" className="text-base font-medium text-gray-900">
              Two-step verification
            </Heading>
            <p className="text-sm text-gray-600">
              {backup
                ? "Enter one of the backup codes you saved when you turned on two-step verification. Each code works once."
                : "Enter the six-digit code from your authenticator app."}
            </p>
            <TextField
              key={screen.method}
              label={backup ? "Backup code" : "Code"}
              isRequired
              value={code}
              onChange={setCode}
              inputMode={backup ? "text" : "numeric"}
              autoComplete="one-time-code"
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- the dialog's only field
              autoFocus
            />
            {error && (
              <p role="alert" className="text-sm text-red-600">
                {error}
              </p>
            )}
            <div className="mt-1 flex items-center justify-between gap-2">
              <Button
                variant="ghost"
                size="sm"
                onPress={() => {
                  show({ kind: "code", method: backup ? "app" : "backup" });
                  setCode("");
                }}
              >
                {backup ? "Use the app instead" : "Use a backup code"}
              </Button>
              <div className="flex gap-2">
                <Button variant="secondary" size="sm" onPress={close}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  isPending={pending === "verify"}
                  isDisabled={!code.trim()}
                >
                  Verify
                </Button>
              </div>
            </div>
          </form>
        </Dialog>
      </Modal>
    );
  }

  if (screen.kind === "forgot") {
    const resetSent = screen.sent;
    return (
      <Modal isOpen isDismissable onOpenChange={(open) => !open && close()} size="sm">
        <Dialog aria-label="Reset your password" className="p-5">
          <form onSubmit={(event) => void requestReset(event)} className="flex flex-col gap-3">
            <Heading slot="title" className="text-base font-medium text-gray-900">
              Reset your password
            </Heading>
            {resetSent ? (
              <output className="block text-sm text-gray-600">{RESET_SENT}</output>
            ) : (
              <>
                <p className="text-sm text-gray-600">
                  Enter the email you sign in with. We'll send you a link to choose a new password.
                </p>
                <TextField
                  label="Email"
                  type="email"
                  isRequired
                  value={email}
                  onChange={setEmail}
                  autoComplete="email"
                  // oxlint-disable-next-line jsx-a11y/no-autofocus -- the dialog's only field
                  autoFocus
                />
              </>
            )}
            {error && (
              <p role="alert" className="text-sm text-red-600">
                {error}
              </p>
            )}
            <div className="mt-1 flex items-center justify-between gap-2">
              <Button
                variant="ghost"
                size="sm"
                onPress={() => show({ kind: "credentials", mode: "sign-in" })}
              >
                Back to sign in
              </Button>
              {resetSent ? (
                <Button size="sm" onPress={close}>
                  Done
                </Button>
              ) : (
                <div className="flex gap-2">
                  <Button variant="secondary" size="sm" onPress={close}>
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    size="sm"
                    isPending={pending === "reset"}
                    isDisabled={!email.trim()}
                  >
                    Send link
                  </Button>
                </div>
              )}
            </div>
          </form>
        </Dialog>
      </Modal>
    );
  }

  const signUp = screen.mode === "sign-up";
  return (
    <Modal isOpen isDismissable onOpenChange={(open) => !open && close()} size="sm">
      <Dialog aria-label={signUp ? "Create an account" : "Sign in"} className="p-5">
        <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
          <Heading slot="title" className="text-base font-medium text-gray-900">
            {signUp ? "Create an account" : "Sign in to Lydie Cloud"}
          </Heading>
          <p className="text-sm text-gray-600">
            {options.reason ??
              "Lydie Cloud keeps your notes on all your devices and lets you write with your team."}
          </p>
          {pending === "google" ? (
            <div className="flex items-center justify-between gap-3 rounded-lg bg-gray-950/3 px-3 py-2.5 text-sm text-gray-700">
              <span>Continue in your browser…</span>
              <Button
                variant="ghost"
                size="xs"
                onPress={() => {
                  api.cancelSignInWith();
                  cancel();
                }}
              >
                Cancel
              </Button>
            </div>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              className="w-full gap-2"
              isDisabled={pending !== null}
              onPress={() => void google()}
            >
              <GoogleIcon className="size-4 shrink-0" />
              Continue with Google
            </Button>
          )}
          <div className="flex items-center gap-2 text-xs text-gray-400" aria-hidden>
            <span className="h-px grow bg-gray-950/8" />
            or
            <span className="h-px grow bg-gray-950/8" />
          </div>
          {signUp && <TextField label="Name" value={name} onChange={setName} autoComplete="name" />}
          <TextField
            label="Email"
            type="email"
            isRequired
            value={email}
            onChange={setEmail}
            autoComplete="email"
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- the dialog's first field
            autoFocus
          />
          <TextField
            label="Password"
            type="password"
            isRequired
            minLength={signUp ? 8 : undefined}
            value={password}
            onChange={setPassword}
            autoComplete={signUp ? "new-password" : "current-password"}
            description={signUp ? "At least 8 characters." : undefined}
          />
          {!signUp && (
            <Button
              variant="ghost"
              size="xs"
              className="-mt-1.5 self-end"
              onPress={() => show({ kind: "forgot", sent: false })}
            >
              Forgot password?
            </Button>
          )}
          {error && (
            <p role="alert" className="text-sm text-red-600">
              {error}
            </p>
          )}
          <div className="mt-1 flex items-center justify-between gap-2">
            <Button
              variant="ghost"
              size="sm"
              onPress={() => show({ kind: "credentials", mode: signUp ? "sign-in" : "sign-up" })}
            >
              {signUp ? "I have an account" : "Create an account"}
            </Button>
            <div className="flex gap-2">
              <Button variant="secondary" size="sm" onPress={close}>
                Cancel
              </Button>
              <Button type="submit" size="sm" isPending={pending === "password"}>
                {signUp ? "Create account" : "Sign in"}
              </Button>
            </div>
          </div>
        </form>
      </Dialog>
    </Modal>
  );
}
