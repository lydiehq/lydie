// Quick capture: a small box that appends a line to the inbox note, without leaving what you are
// doing. In-app shortcut Mod+Shift+I. A global (system-wide) shortcut needs
// the desktop shell to register one and send the command id "quick-capture.open" through
// `platform.menus` (as menu items do); the handler is this command.
import { definePlugin, useApp } from "@lydie/plugin-api";
import { Button, Dialog, FlashRegular, Modal } from "@lydie/plugin-api/ui";
import { useState } from "react";

import { capture } from "./capture.ts";

function CaptureBox({ close }: { close: () => void; props: unknown }) {
  const app = useApp();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await capture(app, text);
      app.notify({ title: "Added to the inbox" });
      close();
    } catch (error) {
      app.notify({ title: "Could not capture", description: String(error), kind: "error" });
      setBusy(false);
    }
  };

  return (
    // Escape or a click outside closes it.
    <Modal isOpen isDismissable onOpenChange={(open) => !open && close()} size="lg">
      <Dialog aria-label="Quick capture" className="p-3">
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {/* Borderless: the box around it is the field. */}
          <textarea
            aria-label="Capture"
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- the box is for typing at once
            autoFocus
            rows={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              // Enter adds; Shift+Enter makes a new line. Not while an input method composes.
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
            placeholder="Write something to keep… (Enter adds, Shift+Enter for a new line)"
            className="resize-none rounded-md px-1 text-sm text-gray-900 outline-none"
          />
          <div className="flex items-center gap-2">
            <span className="grow px-1 text-xs text-gray-500">Adds to the inbox</span>
            <Button size="sm" variant="ghost" onPress={close}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" type="submit" isDisabled={!text.trim() || busy}>
              Add
            </Button>
          </div>
        </form>
      </Dialog>
    </Modal>
  );
}

export const quickCapturePlugin = definePlugin({
  id: "quick-capture",
  name: "Quick capture",
  description: "Jot something down into the inbox from anywhere in the app.",
  activate(ctx) {
    ctx.overlays.register({ id: "quick-capture", component: CaptureBox });
    ctx.commands.register({
      id: "quick-capture.open",
      title: "Quick capture",
      icon: <FlashRegular />,
      group: "General",
      keybinding: "Mod+Shift+I",
      run: ({ app }) => app.overlays.open("quick-capture"),
    });
  },
});

export default quickCapturePlugin;
