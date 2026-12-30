import { useAccount } from "@lydie/plugin-api/hosted";
import { Button, SettingsCard, SettingsRow, SettingsSection } from "@lydie/plugin-api/ui";
import { useState } from "react";

import { DeleteAccountDialog } from "./DeleteAccountDialog.tsx";

export function DeleteAccountSection() {
  const { api, state } = useAccount();
  const [open, setOpen] = useState(false);
  if (!api?.deleteAccount || state.status !== "signed-in") return null;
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
      {open && <DeleteAccountDialog close={() => setOpen(false)} />}
    </SettingsSection>
  );
}
