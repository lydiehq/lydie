import { useApp } from "@lydie/plugin-api";
import {
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsTextInput,
} from "@lydie/plugin-api/ui";
import { useState } from "react";

export const INSERT_ESCAPE_KEY = "insertEscape";

export function VimSettingsPage() {
  const app = useApp();
  const [escape, setEscape] = useState(() => app.storage.get<string>(INSERT_ESCAPE_KEY) ?? "");
  return (
    <SettingsSection title="Insert mode">
      <SettingsCard>
        <SettingsRow
          label="Leave insert mode by typing"
          htmlFor="vim-insert-escape"
          description="Keys that work as Escape when typed one after the other within a second, such as jk or jj. Empty for none."
        >
          <SettingsTextInput
            id="vim-insert-escape"
            value={escape}
            placeholder="jk"
            validate={(value) =>
              value.trim().length === 1 ? "One key would never be typed: use two or more." : ""
            }
            onSave={async (value) => {
              const next = value.trim();
              app.storage.set(INSERT_ESCAPE_KEY, next || null);
              setEscape(next);
            }}
          />
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}
