import { useScreen } from "@lydie/plugin-api/screens";
import { Button, Dialog, Heading, LoadingState, Modal, TextField } from "@lydie/plugin-api/ui";
import { useState } from "react";
import type { FormEvent } from "react";

import { providerNames } from "./format.ts";
import { deleteAccount } from "./screens.ts";
import { useSignInMethods } from "./Security.tsx";

// Opened from the Account settings page, over it (not as an overlay, which would close Settings).
export function DeleteAccountDialog({ close }: { close: () => void }) {
  const [state, dispatch] = useScreen(deleteAccount, null);
  const { notes, phase, message, retry, code: codeLabel, error, pending } = state;
  const methods = useSignInMethods();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  // Nobody is signed in any more.
  if (notes.length === 0) return null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    dispatch({
      type: "deleteAccount",
      ...(state.password ? { password } : {}),
      ...(codeLabel ? { code } : {}),
    });
  };

  return (
    <Modal isOpen isDismissable={!pending} onOpenChange={(open) => !open && close()} size="sm">
      <Dialog aria-label="Delete account" className="p-5">
        <form onSubmit={submit} className="flex flex-col gap-3">
          <Heading slot="title" className="text-base font-medium text-gray-900">
            Delete account
          </Heading>
          <div className="flex flex-col gap-2 text-sm text-gray-600">
            {notes.map((note) => (
              <p key={note}>{note}</p>
            ))}
            {phase === "ready" && !state.password && (
              <p>
                You sign in with {providerNames(methods ?? []) ?? "another service"}: this works
                within 10 minutes of signing in.
              </p>
            )}
            {message && <p>{message}</p>}
          </div>
          {phase === "loading" && <LoadingState />}
          {state.password && (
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
          {codeLabel && (
            <TextField
              label={codeLabel}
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
            <Button variant="secondary" size="sm" onPress={close} isDisabled={pending}>
              Cancel
            </Button>
            {retry && (
              <Button size="sm" onPress={() => dispatch({ type: "retry" })}>
                {retry}
              </Button>
            )}
            {phase === "ready" && (
              <Button
                type="submit"
                size="sm"
                variant="destructive"
                isPending={pending}
                isDisabled={(state.password && !password) || (codeLabel !== null && !code.trim())}
              >
                {state.button}
              </Button>
            )}
          </div>
        </form>
      </Dialog>
    </Modal>
  );
}
