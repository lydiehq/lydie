import { Button, TextField } from "@lydie/ui";
import { useState } from "react";
import type { FormEvent } from "react";

import { RESET_SENT } from "./password.ts";

type Props = {
  email: string;
  onEmailChange: (email: string) => void;
  // Asks the server for the link; rejects only when the request did not get through.
  request: (email: string) => Promise<void>;
  // Back to the sign-in form; no button when absent.
  onBack?: () => void;
  autoFocus?: boolean;
};

const message = (error: unknown) => {
  const e = error as { kind?: string; code?: string } | null;
  if (e?.kind === "network") return "Lydie cannot reach the server. Check your connection.";
  if (e?.code === "rate_limited") return "Too many attempts. Wait a minute and try again.";
  return error instanceof Error ? error.message : String(error);
};

// "Forgot password?" on the pages outside the app and the desktop start screen: the email, then the
// same answer whether or not there is an account for it.
export function ForgotPasswordForm({ email, onEmailChange, request, onBack, autoFocus }: Props) {
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    // Not `try`: the React Compiler skips a component with a condition inside one.
    const failed = await request(email.trim()).then(
      () => null,
      (e: unknown) => ({ error: e }),
    );
    if (failed) setError(message(failed.error));
    else setSent(true);
    setBusy(false);
  };
  if (sent) {
    return (
      <div className="flex flex-col gap-3">
        <output className="block text-sm text-gray-600">{RESET_SENT}</output>
        {onBack && (
          <Button variant="secondary" onPress={onBack}>
            Back to sign in
          </Button>
        )}
      </div>
    );
  }
  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
      <p className="text-sm text-gray-600">
        Enter the email you sign in with. We'll send you a link to choose a new password.
      </p>
      <TextField
        label="Email"
        type="email"
        isRequired
        value={email}
        onChange={onEmailChange}
        autoComplete="email"
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- shown in place of the sign-in form
        autoFocus={autoFocus}
      />
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      <Button type="submit" isPending={busy} isDisabled={!email.trim()}>
        Send link
      </Button>
      {onBack && (
        <Button variant="ghost" size="sm" onPress={onBack}>
          Back to sign in
        </Button>
      )}
    </form>
  );
}
