import { Button, Dialog, Heading, Modal, TextField } from "@lydie/plugin-api/ui";
import { useState } from "react";
import type { FormEvent } from "react";

import { deleteAccountMessage, failureOf } from "./format.ts";

type Props = {
  email: string;
  // null while unknown: the password field shows, since most accounts have one.
  hasPassword: boolean | null;
  twoFactor: boolean;
  onDelete: (input: { password?: string; code?: string }) => Promise<void>;
  close: () => void;
};

// Opened from the Account settings page, over it (not as an overlay, which would close Settings).
export function DeleteAccountDialog({ email, hasPassword, twoFactor, onDelete, close }: Props) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const withPassword = hasPassword !== false;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const failed = await failureOf(
      onDelete({
        ...(withPassword ? { password } : {}),
        ...(twoFactor ? { code: code.replace(/\s+/g, "") } : {}),
      }),
    );
    setBusy(false);
    if (failed) setError(deleteAccountMessage(failed.error));
  };

  return (
    <Modal isOpen isDismissable={!busy} onOpenChange={(open) => !open && close()} size="sm">
      <Dialog aria-label="Delete account" className="p-5">
        <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
          <Heading slot="title" className="text-base font-medium text-gray-900">
            Delete your account?
          </Heading>
          <div className="flex flex-col gap-2 text-sm text-gray-600">
            <p>
              {email} is deleted, with the cloud workspaces only you are in, your sign-ins, API
              tokens, connected apps and backups. This cannot be undone.
            </p>
            <p>
              You leave the workspaces you share with others, and your private pages there are
              deleted. Pages you wrote for others stay. If you own a workspace with other members,
              transfer it or delete it first.
            </p>
            {!withPassword && (
              <p>You sign in with Google: this works within 10 minutes of signing in.</p>
            )}
          </div>
          {withPassword && (
            <TextField
              label="Password"
              type="password"
              isRequired
              value={password}
              onChange={setPassword}
              autoComplete="current-password"
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- the dialog's first field
              autoFocus
            />
          )}
          {twoFactor && (
            <TextField
              label="Code from your authenticator app, or a backup code"
              isRequired
              value={code}
              onChange={setCode}
              autoComplete="one-time-code"
            />
          )}
          {error && (
            <p role="alert" className="text-sm text-red-600">
              {error}
            </p>
          )}
          <div className="mt-1 flex justify-end gap-2">
            <Button variant="secondary" size="sm" onPress={close} isDisabled={busy}>
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              variant="destructive"
              isPending={busy}
              isDisabled={(withPassword && !password) || (twoFactor && !code.trim())}
            >
              Delete account
            </Button>
          </div>
        </form>
      </Dialog>
    </Modal>
  );
}
