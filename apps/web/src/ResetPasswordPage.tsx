// `/reset-password?token=…`: the link in a password reset email, for every client (the desktop app
// sends the person here too). A new password typed twice; then a sign-in with it, which still asks
// for the second step where the account has one. A missing, used or expired link offers a new one.
import { createScopePreference } from "@lydie/sync";
import { Button, Heading, TextField } from "@lydie/ui";
import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";

import { ForgotPasswordForm } from "./ForgotPassword.tsx";
import { localKv, toHostedError, webBase } from "./hosted.ts";
import { newPasswordProblem, PASSWORD_MIN, resetFailure } from "./password.ts";
import { AuthForm, session, useSessionState } from "./standalone.tsx";

const SECURITY = "settings/security";

type Step = "choose" | "done" | "link-spent";

export function ResetPasswordPage() {
  const query = new URLSearchParams(window.location.search);
  const token = query.get("token") ?? "";
  // Back from "Continue with Google" on the done step (the token was dropped from the URL then).
  const providerReturn = query.has("login") || query.has("login_error");
  const [moved, setMoved] = useState(false);
  const [step, setStep] = useState<Step>(token ? "choose" : providerReturn ? "done" : "link-spent");
  const [spentMessage, setSpentMessage] = useState(
    "This link is not complete. Open the whole link from the email, or ask for a new one.",
  );

  return (
    <div className="flex min-h-dvh items-center justify-center bg-canvas p-6">
      <div
        className="w-full max-w-sm rounded-xl bg-surface p-6 shadow-surface ring ring-gray-950/5"
        data-testid="reset-password-page"
      >
        {step === "choose" ? (
          <ChoosePassword
            token={token}
            onDone={() => {
              // The link is spent: a reload or a shared screen should not show it.
              window.history.replaceState(window.history.state, "", window.location.pathname);
              setStep("done");
              setMoved(true);
            }}
            onLinkSpent={(message) => {
              setSpentMessage(message);
              setStep("link-spent");
              setMoved(true);
            }}
          />
        ) : step === "done" ? (
          <Done takesFocus={moved} />
        ) : (
          <LinkSpent message={spentMessage} takesFocus={moved} />
        )}
      </div>
    </div>
  );
}

// `takesFocus`: the form that had it is gone, so the keyboard and a screen reader go on from here.
function Title({
  children,
  intro,
  takesFocus = false,
}: {
  children: ReactNode;
  intro?: ReactNode;
  takesFocus?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (takesFocus) ref.current?.focus();
  }, [takesFocus]);
  return (
    <div ref={ref} tabIndex={-1} className="outline-none">
      <Heading level={1} className="text-lg font-medium text-gray-900">
        {children}
      </Heading>
      {intro && <p className="mt-1 text-sm [overflow-wrap:anywhere] text-gray-600">{intro}</p>}
    </div>
  );
}

function ChoosePassword({
  token,
  onDone,
  onLinkSpent,
}: {
  token: string;
  onDone: () => void;
  onLinkSpent: (message: string) => void;
}) {
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const problem = confirm ? newPasswordProblem(next, confirm) : null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const invalid = newPasswordProblem(next, confirm);
    if (invalid) {
      setError(invalid);
      return;
    }
    setBusy(true);
    setError(null);
    // Not `try`: the React Compiler skips a component with a condition inside one.
    const failed = await session.resetPassword({ token, newPassword: next }).then(
      () => null,
      (e: unknown) => resetFailure(toHostedError(e)),
    );
    setBusy(false);
    if (!failed) onDone();
    else if (failed.linkSpent) onLinkSpent(failed.message);
    else setError(failed.message);
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
      <Title intro="Choose a new password for your Lydie account. Every device signed in to it will be signed out.">
        Choose a new password
      </Title>
      <div className="flex flex-col gap-3">
        <TextField
          label="New password"
          type="password"
          isRequired
          minLength={PASSWORD_MIN}
          value={next}
          onChange={setNext}
          autoComplete="new-password"
          description={`At least ${PASSWORD_MIN} characters.`}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- the page's first field
          autoFocus
        />
        <TextField
          label="Confirm new password"
          type="password"
          isRequired
          value={confirm}
          onChange={setConfirm}
          autoComplete="new-password"
          isInvalid={problem !== null}
          errorMessage={problem ?? undefined}
        />
        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
        <Button type="submit" isPending={busy} isDisabled={!next || !confirm}>
          Set new password
        </Button>
      </div>
    </form>
  );
}

// A reset signs out devices and nothing else. `onOpen`: goes there in place of the link.
function AccessNote({ onOpen }: { onOpen?: () => void }) {
  return (
    <p className="text-sm text-gray-600">
      API tokens and connected apps were not ended. Check them under{" "}
      <a
        className="font-medium text-gray-900 underline underline-offset-2"
        href={`${webBase()}${SECURITY}`}
        onClick={(event) => {
          if (!onOpen || event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          onOpen();
        }}
      >
        Security & access
      </a>
      .
    </p>
  );
}

function Done({ takesFocus }: { takesFocus: boolean }) {
  const state = useSessionState();
  // Signed in from the form here, which is gone then.
  const [wasSignedOut, setWasSignedOut] = useState(false);
  if (state.status === "signed-out" && !wasSignedOut) setWasSignedOut(true);
  const [opening, setOpening] = useState(false);

  // Opens the cloud workspace this browser used last, or the account's first one: without one, the
  // app would start with this browser's own notes.
  const open = async (path = "") => {
    setOpening(true);
    const preference = createScopePreference(localKv);
    const [list, current] = await Promise.all([
      session.workspaces().catch(() => []),
      preference.get(),
    ]);
    const kept = current?.kind === "hosted" && list.some((w) => w.id === current.workspaceId);
    const first = list[0];
    if (!kept && first) await preference.set({ kind: "hosted", workspaceId: first.id });
    window.location.assign(webBase() + path);
  };

  if (state.status === "signed-in") {
    return (
      <div className="flex flex-col gap-4">
        <Title
          key="signed-in"
          intro={`You are signed in as ${state.user.email}.`}
          takesFocus={takesFocus || wasSignedOut}
        >
          Your password is changed
        </Title>
        <AccessNote onOpen={() => void open(SECURITY)} />
        <div className="flex flex-col gap-2">
          <Button onPress={() => void open()} isPending={opening}>
            Open Lydie
          </Button>
          <Button variant="ghost" size="sm" onPress={() => void session.signOut()}>
            Use another account
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <Title key="signed-out" intro="Sign in with your new password." takesFocus={takesFocus}>
        Your password is changed
      </Title>
      <AccessNote />
      <AuthForm initialMode="sign-in" />
    </div>
  );
}

function LinkSpent({ message, takesFocus }: { message: string; takesFocus: boolean }) {
  const [email, setEmail] = useState("");
  return (
    <div className="flex flex-col gap-4">
      <Title intro={message} takesFocus={takesFocus}>
        This link does not work
      </Title>
      <ForgotPasswordForm
        email={email}
        onEmailChange={setEmail}
        request={(address) =>
          session.requestPasswordReset(address).catch((e: unknown) => {
            throw toHostedError(e);
          })
        }
      />
    </div>
  );
}
