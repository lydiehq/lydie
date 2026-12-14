// Pages that run outside the app (invitation, OAuth consent, password reset): one session for the
// hosted API, the signed-in state, and an inline sign-in / sign-up form. No workspace is opened for
// them.
import { LYDIE_VERSION } from "@lydie/contract";
import { createApiCaller } from "@lydie/sdk";
import {
  acceptProviderReturn,
  beginProviderSignIn,
  createSession,
  TWO_FACTOR_REQUIRED,
  withoutProviderReturn,
} from "@lydie/sync";
import { Button, TextField } from "@lydie/ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { FormEvent } from "react";

import { ForgotPasswordForm } from "./ForgotPassword.tsx";
import { apiUrl, toHostedError, WEB_CLIENT } from "./hosted.ts";
import { createWebPlatform } from "./platform.ts";

export const session = createSession({
  baseUrl: apiUrl(),
  secrets: createWebPlatform().secrets,
  version: LYDIE_VERSION,
  client: WEB_CLIENT,
});

// Back from signing in with Google on this page: the token becomes the session (the page then
// renders signed in); an error code is shown by the form. Resolves to that code or null. Only a
// sign-in this browser started counts, and never over a signed-in session (see acceptProviderReturn).
const providerReturn: Promise<string | null> = (async () => {
  const here = new URL(window.location.href);
  if (!here.searchParams.has("login") && !here.searchParams.has("login_error")) return null;
  const current = await session.load().catch(() => session.state.get());
  const returned = acceptProviderReturn(here, localStorage, {
    signedIn: current.status === "signed-in",
  });
  if (!returned) return null;
  window.history.replaceState(window.history.state, "", withoutProviderReturn(here).toString());
  if ("ignored" in returned) return null;
  if ("error" in returned) return returned.error;
  try {
    await session.signInWithToken(returned.token);
    return null;
  } catch (error) {
    return toHostedError(error).code ?? "failed";
  }
})();

const GOOGLE_ERRORS: Record<string, string> = {
  access_denied: "Google sign-in was cancelled.",
  unavailable: "Signing in with Google is not available right now.",
};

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

const CODE_ERRORS: Record<string, string> = {
  INVALID_CODE: "That code is not right. Check the app and try again.",
  INVALID_BACKUP_CODE: "That backup code is not right, or was used already.",
  ACCOUNT_TEMPORARILY_LOCKED: "Too many wrong codes. Wait 15 minutes and try again.",
};

export function AuthForm({ initialMode = "sign-up" }: { initialMode?: "sign-in" | "sign-up" }) {
  const [mode, setMode] = useState<"sign-in" | "sign-up" | "forgot">(initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The password was right and the account asks for a code too.
  const [secondFactor, setSecondFactor] = useState<"app" | "backup" | null>(null);
  const [code, setCode] = useState("");
  useEffect(() => {
    void providerReturn.then((code) => {
      if (code) setError(GOOGLE_ERRORS[code] ?? "Signing in with Google did not work. Try again.");
    });
  }, []);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const credentials = { email: email.trim(), password };
    // Not `try`: the React Compiler skips a component with a condition inside one.
    const failed = await (
      mode === "sign-up"
        ? session.signUp({ ...credentials, ...(name.trim() ? { name: name.trim() } : {}) })
        : session.signIn(credentials)
    ).then(
      () => null,
      (e: unknown) => toHostedError(e),
    );
    if (failed?.code === TWO_FACTOR_REQUIRED) {
      setPassword("");
      setSecondFactor("app");
    } else if (failed) {
      const exists = /already/i.test(failed.message) || /ALREADY/.test(failed.code ?? "");
      setError(
        exists
          ? "There is already an account with this email. Sign in instead."
          : failed.status === 401
            ? "That password does not match."
            : failed.message,
      );
      if (exists) setMode("sign-in");
    }
    setBusy(false);
  };
  const verify = async (event: FormEvent) => {
    event.preventDefault();
    if (!secondFactor) return;
    setBusy(true);
    setError(null);
    const failed = await session.verifySignIn({ code: code.trim(), method: secondFactor }).then(
      () => null,
      (e: unknown) => toHostedError(e),
    );
    if (failed) {
      const failure = (failed.code ?? "").toUpperCase();
      // The pending sign-in is gone: start again from the password.
      const expired = /EXPIRED|TOO_MANY_ATTEMPTS|TWO_FACTOR_COOKIE/.test(failure);
      if (expired) {
        setSecondFactor(null);
        setCode("");
      }
      setError(
        expired
          ? "This sign-in has expired. Sign in again."
          : (CODE_ERRORS[failure] ?? failed.message),
      );
    }
    setBusy(false);
  };
  if (mode === "forgot") {
    return (
      <ForgotPasswordForm
        email={email}
        onEmailChange={setEmail}
        request={(address) =>
          session.requestPasswordReset(address).catch((e: unknown) => {
            throw toHostedError(e);
          })
        }
        onBack={() => setMode("sign-in")}
        autoFocus
      />
    );
  }
  if (secondFactor) {
    const backup = secondFactor === "backup";
    return (
      <form onSubmit={(event) => void verify(event)} className="flex flex-col gap-3">
        <p className="text-sm text-gray-600">
          {backup
            ? "Enter one of the backup codes you saved when you turned on two-step verification."
            : "Enter the six-digit code from your authenticator app."}
        </p>
        <TextField
          key={secondFactor}
          label={backup ? "Backup code" : "Code"}
          isRequired
          value={code}
          onChange={setCode}
          inputMode={backup ? "text" : "numeric"}
          autoComplete="one-time-code"
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- shown in place of the password
          autoFocus
        />
        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
        <Button type="submit" isPending={busy} isDisabled={!code.trim()}>
          Verify
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onPress={() => {
            setSecondFactor(backup ? "app" : "backup");
            setCode("");
            setError(null);
          }}
        >
          {backup ? "Use the app instead" : "Use a backup code"}
        </Button>
      </form>
    );
  }
  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
      {/* Comes back to this page (the invitation or consent request) signed in. */}
      <Button
        variant="secondary"
        onPress={() =>
          window.location.assign(
            session.socialUrl("google", beginProviderSignIn(localStorage, window.location.href)),
          )
        }
      >
        Continue with Google
      </Button>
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
          onPress={() => {
            setMode("forgot");
            setError(null);
          }}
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
        onPress={() => setMode(mode === "sign-up" ? "sign-in" : "sign-up")}
      >
        {mode === "sign-up" ? "I already have an account" : "Create an account instead"}
      </Button>
    </form>
  );
}
