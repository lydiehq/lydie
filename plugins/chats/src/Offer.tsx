// The sidebar's offer of Chats while it is off: only where an agent is on this computer already,
// and until dismissed on this device. It opens the page in Settings; nothing is turned on here.
import { useApp, useDeviceSetting } from "@lydie/plugin-api";
import type { AgentInfo } from "@lydie/plugin-api/hosted";
import { Button, SidebarNotice } from "@lydie/plugin-api/ui";
import { useEffect, useState } from "react";

// The first agent found, by the name people call it ("Claude", not "Claude Code").
export function offerFor(list: readonly AgentInfo[], installed: readonly string[]) {
  const found = list.find((agent) => installed.includes(agent.id));
  if (!found) return null;
  return {
    title: `Use ${found.name.replace(/ (Code|CLI)$/, "")} in Lydie`,
    description: `${found.name} is on this computer. It can read and write your notes when you ask.`,
  };
}

export function ChatsOffer() {
  const app = useApp();
  const agents = app.services?.agents;
  const [dismissed, setDismissed] = useDeviceSetting("offerDismissed", false);
  const [offer, setOffer] = useState<ReturnType<typeof offerFor>>(null);
  useEffect(() => {
    if (!agents || dismissed) return;
    let current = true;
    Promise.all([agents.list(), agents.installed()])
      .then(([list, installed]) => current && setOffer(offerFor(list, installed)))
      // A shell older than this bundle cannot say what is installed: no offer.
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [agents, dismissed]);
  if (!offer || dismissed) return null;
  return (
    <SidebarNotice
      title={offer.title}
      onDismiss={() => setDismissed(true)}
      testId="chats-offer"
      actions={
        <Button
          size="xs"
          variant="secondary"
          onPress={() => app.overlays.open("settings", { page: "chats" })}
        >
          Set up
        </Button>
      }
    >
      {offer.description}
    </SidebarNotice>
  );
}
