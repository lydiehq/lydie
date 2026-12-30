// Settings → Chats: the switch for chats (the plugin's own: the page is there while it is off),
// the agents this device can start and which of them are on it. An agent uses its own sign-in
// (a Claude or ChatGPT subscription, for instance).
import { useApp } from "@lydie/plugin-api";
import type { AgentInfo, AgentsApi } from "@lydie/plugin-api/hosted";
import {
  Button,
  SettingsCard,
  SettingsCardEmpty,
  SettingsRow,
  SettingsSection,
  SettingsSections,
  Switch,
} from "@lydie/plugin-api/ui";
import { useEffect, useState } from "react";

// How an agent signs in, after whether it is on this computer (null: not known yet).
export function agentStatus(agent: AgentInfo, installed: readonly string[] | null): string {
  const signIn = agent.account ? `Signed in: ${agent.account}.` : agent.signIn;
  if (!installed) return signIn;
  if (installed.includes(agent.id)) return `On this computer. ${signIn}`;
  return "Not found on this computer.";
}

export function ChatsSettingsPage() {
  const app = useApp();
  const agents = app.services?.agents;
  const on = app.plugins?.list().find((plugin) => plugin.id === "chats")?.enabled ?? false;
  const [list, setList] = useState<AgentInfo[] | null>(null);
  const [installed, setInstalled] = useState<string[] | null>(null);
  useEffect(() => {
    let current = true;
    agents
      ?.list()
      .then((next) => current && setList(next))
      .catch(() => current && setList([]));
    agents
      ?.installed()
      .then((next) => current && setInstalled(next))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [agents]);

  if (!agents) {
    return (
      <SettingsSections>
        <SettingsSection title="Agents">
          <SettingsCard>
            <SettingsCardEmpty>
              Chats with agents run in the desktop app, in a workspace opened as a folder.
            </SettingsCardEmpty>
          </SettingsCard>
        </SettingsSection>
      </SettingsSections>
    );
  }
  return (
    <SettingsSections>
      <SettingsCard>
        <SettingsRow
          label="Chats with agents"
          description="Ask an agent on this computer about your notes, and let it write in them. What it changes is listed, and can be undone. Off until you turn it on; the window reloads when you do."
        >
          <Switch
            aria-label="Chats with agents"
            isSelected={on}
            onChange={(enabled) => {
              app.plugins?.setEnabled("chats", enabled);
              // A plugin starts and stops with its window.
              window.location.reload();
            }}
          />
        </SettingsRow>
      </SettingsCard>
      <SettingsSection
        title="Agents"
        description="Lydie has no AI of its own, and takes no API keys. A chat runs an agent you have installed, signed in as you use it in a terminal: with your Claude or ChatGPT subscription, for instance. To find them, Lydie only checks whether their commands are on this computer, and what it finds stays here."
      >
        <SettingsCard>
          {(list ?? []).map((agent) => (
            <SettingsRow
              key={agent.id}
              label={agent.name}
              description={agentStatus(agent, installed)}
            />
          ))}
        </SettingsCard>
      </SettingsSection>
    </SettingsSections>
  );
}
