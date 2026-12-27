import { useApp } from "@lydie/plugin-api";
import { useAccount } from "@lydie/plugin-api/hosted";
import { Button, Checkbox, Dialog, Heading, Modal, TextField } from "@lydie/plugin-api/ui";
import { useState } from "react";
import type { FormEvent } from "react";

import { failureOf, newPasswordProblem, PASSWORD_MIN, passwordMessage } from "./format.ts";

// Opened from the Account settings page, over it (not as an overlay, which would close Settings).
export function ChangePasswordDialog({ close }: { close: () => void }) {
  const app = useApp();
  const { api } = useAccount();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [signOutOthers, setSignOutOthers] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Shown once the person has typed both, not while they are still typing the first.
  const problem = confirm ? newPasswordProblem(next, confirm) : null;
  if (!api) return null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const invalid = newPasswordProblem(next, confirm);
    if (invalid) {
      setError(invalid);
      return;
    }
    setBusy(true);
    setError(null);
    const failed = await failureOf(
      api.changePassword({ currentPassword: current, newPassword: next, signOutOthers }),
    );
    setBusy(false);
    if (failed) {
      setError(passwordMessage(failed.error));
      return;
    }
    close();
    app.notify({
      title: "Password changed",
      ...(signOutOthers && { description: "Your other devices are signed out." }),
    });
  };

  return (
    <Modal isOpen isDismissable onOpenChange={(open) => !open && close()} size="sm">
      <Dialog aria-label="Change password" className="p-5">
        <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
          <Heading slot="title" className="text-base font-medium text-gray-900">
            Change password
          </Heading>
          <TextField
            label="Current password"
            type="password"
            isRequired
            value={current}
            onChange={setCurrent}
            autoComplete="current-password"
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- the dialog's first field
            autoFocus
          />
          <TextField
            label="New password"
            type="password"
            isRequired
            minLength={PASSWORD_MIN}
            value={next}
            onChange={setNext}
            autoComplete="new-password"
            description={`At least ${PASSWORD_MIN} characters.`}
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
          <Checkbox isSelected={signOutOthers} onChange={setSignOutOthers}>
            Sign out my other devices
          </Checkbox>
          {error && (
            <p role="alert" className="text-sm text-red-600">
              {error}
            </p>
          )}
          <div className="mt-1 flex justify-end gap-2">
            <Button variant="secondary" size="sm" onPress={close}>
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              isPending={busy}
              isDisabled={!current || !next || !confirm}
            >
              Change password
            </Button>
          </div>
        </form>
      </Dialog>
    </Modal>
  );
}
