import { useApp } from "@lydie/plugin-api";
import { useAccount } from "@lydie/plugin-api/hosted";
import type { AuthProvider } from "@lydie/plugin-api/hosted";
import { useScreen } from "@lydie/plugin-api/screens";
import {
  AppleButton,
  Button,
  Dialog,
  GoogleIcon,
  Heading,
  Modal,
  TextField,
} from "@lydie/plugin-api/ui";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";

import { authMessage, errorMessage, failureOf, providerMessage, RESET_SENT } from "./format.ts";
import { goOn, signIn } from "./screens.ts";
import type { SignInAim } from "./screens.ts";

export type SignInProps = {
  mode?: "sign-in" | "sign-up";
  // "handoff": the caller wants this window's workspace in the cloud. Where the window goes once
  // signed in is decided in `after-sign-in.ts`.
  then?: "handoff" | null;
  // The page to open once signed in, when it is not the focused tab's: a page of the settings, which
  // this dialog takes the place of.
  at?: string | null;
  email?: string;
  reason?: string;
  // A provider sign-in that came back with this error code.
  error?: string;
};

// Beside signing in, which is the shared screen `signIn`: what only the web has.
type Beside = { kind: "sign-up" } | { kind: "forgot"; sent: boolean };

export function SignInDialog({ close, props }: { close: () => void; props: unknown }) {
  const app = useApp();
  const { api } = useAccount();
  const options = (props ?? {}) as SignInProps;
  const [code, setCode] = useState("");
  const [aim] = useState<SignInAim>(() => ({
    then: options.then ?? null,
    at: options.at ?? app.activeTab()?.path ?? null,
  }));
  const [state, dispatch] = useScreen(signIn, aim, (effect) => {
    if (effect.type === "clearCode") setCode("");
  });
  // `sent`: the reset link was asked for (the answer is the same whether or not there is an account).
  const [beside, setBeside] = useState<Beside | null>(
    options.mode === "sign-up" ? { kind: "sign-up" } : null,
  );
  const [email, setEmail] = useState(options.email ?? state.email);
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  // Of what is beside the shared screen.
  const [working, setWorking] = useState(false);
  const live = useRef(true);
  // What went wrong before the person turned to something else.
  const [isPast, setIsPast] = useState(false);
  const [problem, setProblem] = useState<string | null>(
    options.error ? providerMessage(options.error) : null,
  );
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  // Only once the server says so: one that has no Apple would send the person away for nothing.
  const [offersApple, setOffersApple] = useState(false);
  useEffect(() => {
    let isLive = true;
    void api?.signInProviders().then((all) => isLive && setOffersApple(all.includes("apple")));
    return () => {
      isLive = false;
    };
  }, [api]);

  if (!api) return null;

  const error = problem ?? (isPast ? null : state.error);
  const pending = working || state.pending !== null;

  const show = (next: Beside | null) => {
    setBeside(next);
    setProblem(null);
    setIsPast(true);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    setIsPast(beside !== null);
    if (beside?.kind === "sign-up") void signUp();
    else dispatch({ type: "signIn", email, password });
  };

  const continueWith = (provider: AuthProvider) => {
    setProblem(null);
    setIsPast(false);
    dispatch({ type: "useProvider", provider });
  };

  const signUp = async () => {
    if (pending) return;
    setWorking(true);
    const failed = await failureOf(
      api.signUp({ email: email.trim(), password, ...(name.trim() ? { name: name.trim() } : {}) }),
    );
    if (!live.current) return;
    setWorking(false);
    if (failed) return setProblem(authMessage(failed.error, "sign-up"));
    // It closes first, so nothing after that may fail onto it.
    close();
    // A new account starts at its workspace's home.
    await goOn(app, api, { ...aim, at: null }, "sign-up");
  };

  const requestReset = async (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    setWorking(true);
    setProblem(null);
    const failed = await failureOf(api.requestPasswordReset(email.trim()));
    if (!live.current) return;
    setWorking(false);
    if (failed) setProblem(errorMessage(failed.error));
    else setBeside({ kind: "forgot", sent: true });
  };

  if (state.step !== "password") {
    const backup = state.step === "backupCode";
    return (
      <Modal isOpen isDismissable onOpenChange={(open) => !open && close()} size="sm">
        <Dialog aria-label="Two-step verification" className="p-5">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              dispatch({ type: "verify", code });
            }}
            className="flex flex-col gap-3"
          >
            <Heading slot="title" className="text-base font-medium text-gray-900">
              Two-step verification
            </Heading>
            <p className="text-sm text-gray-600">{state.note}</p>
            <TextField
              key={state.step}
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
              <Button variant="ghost" size="sm" onPress={() => dispatch({ type: "useOther" })}>
                {state.other}
              </Button>
              <div className="flex gap-2">
                <Button variant="secondary" size="sm" onPress={close}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  isPending={state.pending === "form"}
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

  if (beside?.kind === "forgot") {
    const resetSent = beside.sent;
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
              <Button variant="ghost" size="sm" onPress={() => show(null)}>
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
                  <Button type="submit" size="sm" isPending={working} isDisabled={!email.trim()}>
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

  const isNew = beside !== null;
  return (
    <Modal isOpen isDismissable onOpenChange={(open) => !open && close()} size="sm">
      <Dialog aria-label={isNew ? "Create an account" : "Sign in"} className="p-5">
        <form onSubmit={submit} className="flex flex-col gap-3">
          <Heading slot="title" className="text-base font-medium text-gray-900">
            {isNew ? "Create an account" : "Sign in to Lydie Cloud"}
          </Heading>
          <p className="text-sm text-gray-600">
            {options.reason ??
              "Lydie Cloud keeps your notes on all your devices and lets you write with your team."}
          </p>
          {state.pending === "google" || state.pending === "apple" ? (
            <div className="flex items-center justify-between gap-3 rounded-lg bg-gray-950/3 px-3 py-2.5 text-sm text-gray-700">
              <span>Continue in your browser…</span>
              <Button variant="ghost" size="xs" onPress={() => api.cancelSignInWith()}>
                Cancel
              </Button>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <Button
                variant="secondary"
                className="w-full gap-2"
                isDisabled={pending}
                onPress={() => continueWith("google")}
              >
                <GoogleIcon className="size-4 shrink-0" />
                Continue with Google
              </Button>
              {offersApple && state.providers.includes("apple") && (
                <AppleButton
                  className="w-full"
                  isDisabled={pending}
                  onPress={() => continueWith("apple")}
                />
              )}
            </div>
          )}
          <div className="flex items-center gap-2 text-xs text-gray-400" aria-hidden>
            <span className="h-px grow bg-gray-950/8" />
            or
            <span className="h-px grow bg-gray-950/8" />
          </div>
          {isNew && <TextField label="Name" value={name} onChange={setName} autoComplete="name" />}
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
            minLength={isNew ? 8 : undefined}
            value={password}
            onChange={setPassword}
            autoComplete={isNew ? "new-password" : "current-password"}
            description={isNew ? "At least 8 characters." : undefined}
          />
          {!isNew && (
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
              onPress={() => show(isNew ? null : { kind: "sign-up" })}
            >
              {isNew ? "I have an account" : "Create an account"}
            </Button>
            <div className="flex gap-2">
              <Button variant="secondary" size="sm" onPress={close}>
                Cancel
              </Button>
              <Button type="submit" size="sm" isPending={working || state.pending === "form"}>
                {isNew ? "Create account" : "Sign in"}
              </Button>
            </div>
          </div>
        </form>
      </Dialog>
    </Modal>
  );
}
