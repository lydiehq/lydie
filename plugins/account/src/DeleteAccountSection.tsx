import { useAccount } from "@lydie/plugin-api/hosted";
import { Button, SettingsCard, SettingsRow, SettingsSection } from "@lydie/plugin-api/ui";
import { useState } from "react";

import { DeleteAccountDialog } from "./DeleteAccountDialog.tsx";

export function DeleteAccountSection({ hasPassword }: { hasPassword: boolean | null }) {
  const { api, state } = useAccount();
  const [open, setOpen] = useState(false);
  if (!api?.deleteAccount || state.status !== "signed-in") return null;
  const deleteAccount = api.deleteAccount;
  return (
    <SettingsSection title="Delete account">
      <SettingsCard>
        <SettingsRow
          label="Delete your account"
          description="Deletes your Lydie Cloud account and the workspaces only you are in. This cannot be undone."
        >
          <Button size="sm" variant="destructive" onPress={() => setOpen(true)}>
            Delete account…
          </Button>
        </SettingsRow>
      </SettingsCard>
      {open && (
        <DeleteAccountDialog
          email={state.user.email}
          hasPassword={hasPassword}
          twoFactor={state.user.twoFactorEnabled === true}
          onDelete={(input) => deleteAccount(input)}
          close={() => setOpen(false)}
        />
      )}
    </SettingsSection>
  );
}
