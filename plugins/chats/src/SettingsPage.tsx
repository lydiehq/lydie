// Settings → Chats: the agents this device can start, and an API key for those that take one.
// Without a key an agent uses its own sign-in (a Claude or ChatGPT subscription, for instance).
import { useApp } from "@lydie/plugin-api";
import type { AgentInfo, AgentsApi } from "@lydie/plugin-api/hosted";
import {
  Button,
  SettingsCard,
  SettingsCardEmpty,
  SettingsRow,
  SettingsSection,
  SettingsSections,
  TextField,
} from "@lydie/plugin-api/ui";
import { useEffect, useState } from "react";

function AgentKey({
  agent,
  agents,
  onChange,
}: {
  agent: AgentInfo;
  agents: AgentsApi;
  onChange: (list: AgentInfo[]) => void;
}) {
  const app = useApp();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const store = async (value: string | null) => {
    setBusy(true);
    try {
      onChange(await agents.setKey(agent.id, value));
      setKey("");
    } catch (error) {
      app.notify({
        title: value === null ? "Could not remove the key" : "Could not save the key",
        description: error instanceof Error ? error.message : String(error),
        kind: "error",
      });
    }
    setBusy(false);
  };
  if (!agent.keyName) return null;
  if (agent.hasKey) {
    return (
      <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => void store(null)}>
        Remove key
      </Button>
    );
  }
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (key.trim()) void store(key.trim());
      }}
    >
      <TextField
        aria-label={`API key for ${agent.name}`}
        type="password"
        autoComplete="off"
        placeholder={agent.keyName}
        className="w-56"
        value={key}
        onChange={setKey}
      />
      <Button size="sm" variant="secondary" type="submit" isDisabled={busy || !key.trim()}>
        Save
      </Button>
    </form>
  );
}

export function ChatsSettingsPage() {
  const agents = useApp().services?.agents;
  const [list, setList] = useState<AgentInfo[] | null>(null);
  useEffect(() => {
    let current = true;
    agents
      ?.list()
      .then((next) => current && setList(next))
      .catch(() => current && setList([]));
    return () => {
      current = false;
    };
  }, [agents]);

  return (
    <SettingsSections>
      <SettingsSection
        title="Agents"
        description="A chat runs an agent installed on this computer, which reads and changes your notes through Lydie. Each one signs in by itself: with the account or subscription you use it with in a terminal, or with an API key kept in this computer's keychain."
      >
        <SettingsCard>
          {!agents ? (
            <SettingsCardEmpty>
              Chats with agents run in the desktop app, in a workspace opened as a folder.
            </SettingsCardEmpty>
          ) : (
            (list ?? []).map((agent) => (
              <SettingsRow
                key={agent.id}
                label={agent.name}
                description={
                  agent.hasKey
                    ? `Uses the API key stored on this computer (${agent.keyName}).`
                    : agent.account
                      ? `Signed in: ${agent.account}.`
                      : agent.signIn
                }
              >
                <AgentKey agent={agent} agents={agents} onChange={setList} />
              </SettingsRow>
            ))
          )}
        </SettingsCard>
      </SettingsSection>
    </SettingsSections>
  );
}
