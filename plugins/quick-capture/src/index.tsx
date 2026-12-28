// Quick capture: a small box that sends what you write to the inbox, a new page or the end of an
// existing page, without leaving what you are doing. In-app shortcut Mod+Shift+I. A global
// (system-wide) shortcut needs the desktop shell to register one and send the command id
// "quick-capture.open" through `platform.menus` (as menu items do); the handler is this command.
import { definePlugin, loadFindCandidates, useApp, useAsyncAction } from "@lydie/plugin-api";
import type { FindCandidate } from "@lydie/plugin-api";
import {
  Button,
  Dialog,
  DownRegular,
  Edit2Regular,
  FileNewRegular,
  FlashRegular,
  Modal,
  Toolbar,
} from "@lydie/plugin-api/ui";
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";

import { draftText, keepDraft, MODES, send } from "./capture.ts";
import type { Mode, Target } from "./capture.ts";
import { DestinationPicker } from "./DestinationPicker.tsx";

const MODE_KEY = "mode";
const PARENT_KEY = "parent";
const APPEND_KEY = "appendTo";

type After = "close" | "open" | "continue";

const MODE_INFO: Record<
  Mode,
  { label: string; icon: ReactNode; placeholder: string; send: string; sent: string }
> = {
  inbox: {
    label: "Add to the inbox",
    icon: <FlashRegular />,
    placeholder: "Write something to keep…",
    send: "Add",
    sent: "Added to the inbox",
  },
  page: {
    label: "New page",
    icon: <FileNewRegular />,
    placeholder: "A title, then on the next lines what the page says…",
    send: "Create",
    sent: "Page created",
  },
  append: {
    label: "Add to a page",
    icon: <Edit2Regular />,
    placeholder: "Write something to add to the end of the page…",
    send: "Add",
    sent: "Added to the page",
  },
};

type Props = { close: () => void; props: unknown; standalone?: boolean };

function CaptureBox({ close, standalone = false }: Props) {
  const app = useApp();
  const [text, setText] = useState(() => draftText());
  const latest = useRef(text);
  const write = (value: string) => {
    latest.current = value;
    setText(value);
  };
  useEffect(() => () => keepDraft(latest.current), []);

  const [mode, setMode] = useState<Mode>(() => {
    const stored = app.storage.get<Mode>(MODE_KEY);
    return stored && MODES.includes(stored) ? stored : "inbox";
  });
  const [parentId, setParentId] = useState(() => app.storage.get<string>(PARENT_KEY) ?? null);
  const [appendId, setAppendId] = useState(() => app.storage.get<string>(APPEND_KEY) ?? null);
  const [picking, setPicking] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const [candidates, setCandidates] = useState<FindCandidate[] | null>(null);
  // Read again after a capture that keeps the box open: the page it made can be picked next.
  const [sent, setSent] = useState(0);
  useEffect(() => {
    let live = true;
    void loadFindCandidates(app).then((list) => {
      if (live) setCandidates(list);
    });
    return () => {
      live = false;
    };
  }, [app, sent]);

  // A remembered page that is gone (deleted, another workspace) is no destination.
  const known = (id: string | null) =>
    id === null ? null : candidates ? (candidates.find((c) => c.id === id) ?? null) : null;
  const parent = known(parentId);
  const appendTo = known(appendId);
  const target: Target | null =
    mode === "inbox"
      ? { mode }
      : mode === "page"
        ? { mode, parentId: candidates && !parent ? null : parentId }
        : appendTo
          ? { mode, docId: appendTo.id }
          : null;

  const chooseMode = (next: Mode) => {
    setMode(next);
    app.storage.set(MODE_KEY, next);
    setPicking(false);
  };

  const sending = useAsyncAction(async (after: After) => {
    if (!text.trim()) return;
    if (!target) {
      setPicking(true);
      return;
    }
    const sentText = text;
    setFailure(null);
    let docId: string | null;
    try {
      docId = await send(app, target, sentText);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
      return;
    }
    if (!docId) return;
    const id = docId;
    if (after === "open") app.openDoc(id);
    else {
      app.notify({
        title: MODE_INFO[target.mode].sent,
        action: { label: "Open", onPress: () => app.openDoc(id) },
      });
    }
    // What was typed while it was being sent stays.
    if (latest.current === sentText) write("");
    if (after === "continue") setSent((n) => n + 1);
    else close();
  });

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const mod = event.metaKey || event.ctrlKey;
    let handled = true;
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      // Shift+Enter makes a new line.
      if (event.shiftKey) return;
      void sending.run(mod ? "open" : event.altKey ? "continue" : "close");
    } else if (mod && !event.shiftKey && !event.altKey && ["1", "2", "3"].includes(event.key)) {
      chooseMode(MODES[Number(event.key) - 1]!);
    } else if (mod && event.shiftKey && event.key.toLowerCase() === "o" && mode !== "inbox") {
      setPicking(true);
    } else handled = false;
    if (handled) {
      event.preventDefault();
      // The app's own shortcuts (Mod+1 is a tab) must not run too.
      event.stopPropagation();
    }
  };

  const info = MODE_INFO[mode];
  // In a browser tab Mod+1 and Mod+Shift+O are the browser's: the buttons do it there.
  const caps = (binding: string) => (app.bindingWorks(binding) ? app.keyCaps(binding) : null);
  const destination =
    mode === "page"
      ? `In ${parent ? parent.title || "Untitled" : "the top level"}`
      : appendTo
        ? `To ${appendTo.title || "Untitled"}`
        : "Choose a page";

  const content = (
    <>
      {picking && mode !== "inbox" ? (
        <DestinationPicker
          mode={mode}
          candidates={candidates}
          onCancel={() => setPicking(false)}
          onPick={(id) => {
            if (mode === "page") {
              setParentId(id);
              app.storage.set(PARENT_KEY, id);
            } else {
              setAppendId(id);
              app.storage.set(APPEND_KEY, id);
            }
            setPicking(false);
          }}
        />
      ) : (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void sending.run("close");
          }}
        >
          <div className="flex h-6 items-center">
            {mode === "inbox" ? (
              <span className="px-1 text-xs text-gray-500">To the inbox</span>
            ) : (
              <Button
                size="xs"
                variant="ghost"
                aria-label={`Destination: ${destination}`}
                tooltip="Change where it goes"
                tooltipOptions={{ hotkeys: caps("Mod+Shift+O") }}
                onPress={() => setPicking(true)}
                className="max-w-full"
              >
                <span className="truncate">{destination}</span>
                <DownRegular data-icon="inline-end" />
              </Button>
            )}
          </div>
          {/* Borderless: the box around it is the field. */}
          <textarea
            aria-label="Capture"
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- the box is for typing at once
            autoFocus
            rows={4}
            value={text}
            onChange={(e) => write(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={info.placeholder}
            className="resize-none rounded-md px-1 text-sm text-gray-900 outline-none"
          />
          {failure && (
            <p role="alert" className="px-1 text-xs text-red-600">
              Could not capture: {failure}
            </p>
          )}
          <div className="flex items-center gap-1">
            <Toolbar aria-label="What to make" className="grow items-center gap-1">
              {MODES.map((m, i) => (
                <Button
                  key={m}
                  size="icon-sm"
                  variant="ghost"
                  aria-label={MODE_INFO[m].label}
                  aria-pressed={m === mode}
                  data-current={m === mode || undefined}
                  tooltipOptions={{ hotkeys: caps(`Mod+${i + 1}`) }}
                  onPress={() => chooseMode(m)}
                >
                  {MODE_INFO[m].icon}
                </Button>
              ))}
            </Toolbar>
            <span className="px-1 text-xs text-gray-500">
              {app.formatKeybinding("Mod+Enter")} opens it · {app.formatKeybinding("Alt+Enter")}{" "}
              keeps writing
            </span>
            <Button
              size="sm"
              variant="primary"
              type="submit"
              isDisabled={!text.trim()}
              isPending={sending.pending}
            >
              {info.send}
            </Button>
          </div>
        </form>
      )}
    </>
  );

  if (standalone) {
    return (
      <section aria-label="Quick capture" className="p-3">
        {content}
      </section>
    );
  }
  return (
    // Escape or a click outside closes it.
    <Modal isOpen isDismissable onOpenChange={(open) => !open && close()} size="lg">
      <Dialog aria-label="Quick capture" className="p-3">
        {content}
      </Dialog>
    </Modal>
  );
}

export const quickCapturePlugin = definePlugin({
  id: "quick-capture",
  name: "Quick capture",
  description: "Jot something down into the inbox, a new page or an existing page.",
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
