import { useApp, useQuerySelect, useWorkspace, useWorkspaceName } from "@lydie/plugin-api";
import { useAccount } from "@lydie/plugin-api/hosted";
import type { AccountApi } from "@lydie/plugin-api/hosted";
import {
  Button,
  Dialog,
  Heading,
  Modal,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  TextField,
} from "@lydie/plugin-api/ui";
import { useState } from "react";
import type { FormEvent } from "react";

// Typed names compare without the spaces around them, as the server compares them.
export function nameMatches(typed: string, name: string): boolean {
  return typed.trim() !== "" && typed.trim() === name.trim();
}

type DialogProps = {
  name: string;
  // It is gone already; what failed was opening another workspace.
  deleted?: boolean;
  // Rejects with the reason it could not.
  onDelete: () => Promise<void>;
  close: () => void;
};

// Rendered by the page (an overlay would close Settings).
export function DeleteWorkspaceDialog({ name, deleted = false, onDelete, close }: DialogProps) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !nameMatches(typed, name)) return;
    setBusy(true);
    setError(null);
    const failed = await onDelete().then(
      () => null,
      (reason: unknown) => (reason instanceof Error ? reason.message : String(reason)),
    );
    setBusy(false);
    if (failed) setError(failed);
  };
  return (
    <Modal isOpen isDismissable={!busy} onOpenChange={(open) => !open && close()} size="sm">
      <Dialog aria-label="Delete workspace" className="p-5">
        <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
          <Heading slot="title" className="text-base font-medium text-gray-900">
            Delete {name}?
          </Heading>
          <p className="text-sm text-gray-600">
            Every page, file, database and comment in it is deleted for everyone, with its members,
            sharing and public links, connections, API tokens and backups. This cannot be undone.
          </p>
          <TextField
            label={`Type “${name}” to confirm`}
            isRequired
            value={typed}
            onChange={setTyped}
            autoComplete="off"
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- the dialog's only field
            autoFocus
          />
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
              isDisabled={!nameMatches(typed, name)}
            >
              {deleted ? "Try again" : "Delete workspace"}
            </Button>
          </div>
        </form>
      </Dialog>
    </Modal>
  );
}

// Where the window goes once its workspace is gone: another cloud workspace of the account, else
// this device's own.
async function leave(api: AccountApi, deleted: string) {
  const others = await api.workspaces().catch(() => []);
  const next = others.find((w) => w.id !== deleted);
  await api.openScope(
    next ? { kind: "hosted", workspaceId: next.id } : { kind: "local", workspaceId: null },
  );
}

// A retry after the window failed to move on only moves it: the workspace is gone already.
export async function deleteThenLeave(steps: {
  deleted: boolean;
  remove: () => Promise<unknown>;
  onDeleted: () => void;
  leave: () => Promise<void>;
}) {
  if (!steps.deleted) {
    await steps.remove();
    steps.onDeleted();
  }
  await steps.leave();
}

// A cloud workspace's owner deletes it. Folder and browser workspaces have no such section: a
// folder is taken off the list in the workspace menu, and this browser's workspace is the only
// copy of its pages.
export function DeleteWorkspaceSection() {
  const app = useApp();
  const workspace = useWorkspace();
  const name = useWorkspaceName();
  const { api, state } = useAccount();
  const [open, setOpen] = useState(false);
  // Deleted, but the window could not move on yet: trying again only moves it.
  const [deleted, setDeleted] = useState(false);
  const me = state.status === "signed-out" ? null : state.user.id;
  const hosted = api?.scope.kind === "hosted" && workspace.mode === "synced";
  const role = useQuerySelect(
    "workspace.members",
    hosted ? { workspaceId: workspace.workspaceId } : null,
    (members) => members.data.find((m) => m.userId === me)?.role ?? null,
  );
  if (!api || !hosted || role !== "owner") return null;
  return (
    <SettingsSection title="Delete workspace">
      <SettingsCard>
        <SettingsRow
          label="Delete this workspace"
          description="Deletes it for everyone, with all its pages and files. This cannot be undone."
        >
          <Button size="sm" variant="destructive" onPress={() => setOpen(true)}>
            Delete workspace…
          </Button>
        </SettingsRow>
      </SettingsCard>
      {open && (
        <DeleteWorkspaceDialog
          name={name}
          close={() => setOpen(false)}
          deleted={deleted}
          onDelete={() =>
            deleteThenLeave({
              deleted,
              remove: () =>
                api.call("workspace.delete", { workspaceId: workspace.workspaceId, name }),
              onDeleted: () => {
                setDeleted(true);
                app.notify({ title: `${name} was deleted` });
              },
              leave: () => leave(api, workspace.workspaceId),
            })
          }
        />
      )}
    </SettingsSection>
  );
}
