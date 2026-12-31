// Pages that run outside the app (invitation, OAuth consent, password reset): one session for the
// hosted API, the signed-in state, and an inline sign-in / sign-up form. No workspace is opened for
// them.
import { LYDIE_VERSION } from "@lydie/contract";
import { createApiCaller } from "@lydie/sdk";
import { createSession, TWO_FACTOR_REQUIRED } from "@lydie/sync";
import type { AuthProvider } from "@lydie/sync";
import { AppleButton, Button, TextField } from "@lydie/ui";
import { useEffect, useReducer, useState, useSyncExternalStore } from "react";
import type { FormEvent } from "react";

import { authReducer, initialAuth, secondFactorFailure } from "./auth-form.ts";
import type { AuthMode } from "./auth-form.ts";
import { ForgotPasswordForm } from "./ForgotPassword.tsx";
import { apiUrl, toHostedError, WEB_CLIENT } from "./hosted.ts";
import { createWebPlatform } from "./platform.ts";
import { beginSignIn, finishSignIn } from "./provider-sign-in.ts";
import { SecondFactorForm } from "./SecondFactorForm.tsx";

export const session = createSession({
  baseUrl: apiUrl(),
  secrets: createWebPlatform().secrets,
  version: LYDIE_VERSION,
  client: WEB_CLIENT,
});

// Back from signing in with a provider on this page: the token becomes the session (the page then
// renders signed in); an error code is shown by the form. Resolves to that code or null. Only a
// sign-in this browser started counts, and never over a signed-in session (see acceptProviderReturn).
const providerReturn: Promise<string | null> = finishSignIn(session).then(
  (finished) => finished?.error ?? null,
);

const PROVIDER_ERRORS: Record<string, string> = {
  access_denied: "The sign-in was cancelled.",
  unavailable: "Signing in this way is not available right now.",
  account_not_linked:
    "There is already a Lydie account with this email. Sign in the way you did before.",
};

// Comes back to this page (the invitation or consent request) signed in.
const continueWith = (provider: AuthProvider) =>
  window.location.assign(
    beginSignIn(session, provider, { returnTo: window.location.href, intent: null }).url,
  );

export const api = createApiCaller(async (request) => {
  try {
    return (
      await session.api.send(request.method, request.path, {
        ...(request.body !== undefined ? { body: request.body } : {}),
      })
    ).data;
  } catch (error) {
    throw toHostedError(error);
  }
});

export function useSessionState() {
  return useSyncExternalStore(
    (listener) => session.state.subscribe(() => listener()),
    () => session.state.get(),
  );
}

export function AuthForm({ initialMode = "sign-up" }: { initialMode?: AuthMode }) {
  const [state, send] = useReducer(authReducer, initialMode, initialAuth);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [offersApple, setOffersApple] = useState(false);
  useEffect(() => {
    let isLive = true;
    void session.signInProviders().then((all) => isLive && setOffersApple(all.includes("apple")));
    return () => {
      isLive = false;
    };
  }, []);
  useEffect(() => {
    void providerReturn.then((code) => {
      if (code) {
        send({
          type: "failed",
          error: PROVIDER_ERRORS[code] ?? "Signing in did not work. Try again.",
        });
      }
    });
  }, []);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (state.step !== "credentials" || state.pending) return;
    send({ type: "submit" });
    const credentials = { email: email.trim(), password };
    // Not `try`: the React Compiler skips a component with a condition inside one.
    const failed = await (
      state.mode === "sign-up"
        ? session.signUp({ ...credentials, ...(name.trim() ? { name: name.trim() } : {}) })
        : session.signIn(credentials)
    ).then(
      () => null,
      (e: unknown) => toHostedError(e),
    );
    if (!failed) return send({ type: "done" });
    if (failed.code === TWO_FACTOR_REQUIRED) {
      setPassword("");
      setCode("");
      return send({ type: "two-factor" });
    }
    const exists = /already/i.test(failed.message) || /ALREADY/.test(failed.code ?? "");
    send({
      type: "failed",
      error: exists
        ? "There is already an account with this email. Sign in instead."
        : failed.status === 401
          ? "That password does not match."
          : failed.message,
      ...(exists ? { mode: "sign-in" as const } : {}),
    });
  };
  const verify = async () => {
    if (state.step !== "second-factor" || state.pending) return;
    send({ type: "submit" });
    const failed = await session.verifySignIn({ code: code.trim(), method: state.method }).then(
      () => null,
      (e: unknown) => toHostedError(e),
    );
    if (!failed) return send({ type: "done" });
    const next = secondFactorFailure(failed);
    if (next.type === "expired") setCode("");
    send(next);
  };
  if (state.step === "forgot") {
    return (
      <ForgotPasswordForm
        email={email}
        onEmailChange={setEmail}
        request={(address) =>
          session.requestPasswordReset(address).catch((e: unknown) => {
            throw toHostedError(e);
          })
        }
        onBack={() => send({ type: "back" })}
        autoFocus
      />
    );
  }
  if (state.step === "second-factor") {
    return (
      <SecondFactorForm
        method={state.method}
        code={code}
        onCodeChange={setCode}
        pending={state.pending}
        error={state.error}
        onSubmit={() => void verify()}
        onSwitchMethod={() => {
          setCode("");
          send({ type: "method" });
        }}
      />
    );
  }
  const { mode, error } = state;
  const busy = state.pending !== null;
  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
      <Button variant="secondary" isDisabled={busy} onPress={() => continueWith("google")}>
        Continue with Google
      </Button>
      {offersApple && <AppleButton isDisabled={busy} onPress={() => continueWith("apple")} />}
      <TextField
        label="Email"
        type="email"
        isRequired
        value={email}
        onChange={setEmail}
        autoComplete="email"
      />
      {mode === "sign-up" && <TextField label="Name" value={name} onChange={setName} />}
      <TextField
        label="Password"
        type="password"
        isRequired
        value={password}
        onChange={setPassword}
        autoComplete={mode === "sign-up" ? "new-password" : "current-password"}
        description={mode === "sign-up" ? "At least 8 characters." : undefined}
      />
      {mode === "sign-in" && (
        <Button
          variant="ghost"
          size="xs"
          className="-mt-1.5 self-end"
          isDisabled={busy}
          onPress={() => send({ type: "forgot" })}
        >
          Forgot password?
        </Button>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      <Button type="submit" isPending={busy}>
        {mode === "sign-up" ? "Create account" : "Sign in"}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        isDisabled={busy}
        onPress={() => send({ type: "mode", mode: mode === "sign-up" ? "sign-in" : "sign-up" })}
      >
        {mode === "sign-up" ? "I already have an account" : "Create an account instead"}
      </Button>
    </form>
  );
}
