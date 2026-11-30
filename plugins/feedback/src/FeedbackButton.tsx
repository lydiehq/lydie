import { useApp } from "@lydie/plugin-api";
import { Button, Chat3Regular, Menu, MenuItem, MenuTrigger } from "@lydie/plugin-api/ui";

import { FEEDBACK_COMMANDS } from "./commands.tsx";

// In the sidebar footer, after "What's new": the three ways to tell us something.
export function FeedbackButton() {
  const app = useApp();
  return (
    <MenuTrigger>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Send feedback"
        tooltipOptions={{ placement: "top", offset: 8 }}
        data-testid="feedback-button"
        className="text-gray-500 hover:text-gray-700"
      >
        <Chat3Regular className="size-4" />
      </Button>
      <Menu
        aria-label="Send feedback"
        placement="top start"
        popoverClassName="min-w-[200px]"
        onAction={(key) => void app.runCommand(String(key))}
      >
        {FEEDBACK_COMMANDS.map((command) => (
          <MenuItem key={command.id} id={command.id} icon={command.icon}>
            {command.title}
          </MenuItem>
        ))}
      </Menu>
    </MenuTrigger>
  );
}
