import { useApp, useAsyncAction } from "@lydie/plugin-api";
import type { SendPart, SendTarget } from "@lydie/plugin-api";
import {
  Button,
  Checkbox,
  Radio,
  RadioGroup,
  SettingsSection,
  SettingsSections,
  TextField,
} from "@lydie/plugin-api/ui";
import { useEffect, useState } from "react";

import { splitArgs } from "./send.ts";

const PARTS: { id: SendPart; label: string }[] = [
  { id: "pdf", label: "PDF" },
  { id: "json", label: "Data (JSON)" },
  { id: "markdown", label: "Markdown" },
];

const partLabel = (part: SendPart) => PARTS.find((p) => p.id === part)!.label;

const message = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/^\[lydie:[a-z-]+\] /, "");

// Settings → Send to: the shortcuts and programs a page can be handed to on this computer.
// `changed`: the plugin's, to offer them in the pages' menus.
export function SendSettingsPage({ changed }: { changed: () => void }) {
  const app = useApp();
  const sendTo = app.sendTo;
  const [targets, setTargets] = useState<readonly SendTarget[]>([]);
  const [kind, setKind] = useState<"shortcut" | "command">(
    sendTo?.shortcuts ? "shortcut" : "command",
  );
  const [name, setName] = useState("");
  const [shortcut, setShortcut] = useState("");
  const [args, setArgs] = useState("");
  const [parts, setParts] = useState<readonly SendPart[]>(["pdf"]);

  useEffect(() => {
    let live = true;
    void sendTo?.targets().then((list) => {
      if (live) setTargets(list);
    });
    return () => {
      live = false;
    };
  }, [sendTo]);

  const refresh = async () => {
    if (!sendTo) return;
    setTargets(await sendTo.targets());
    changed();
  };
  const add = useAsyncAction(async () => {
    if (!sendTo) return;
    const added = await sendTo.add(
      kind === "shortcut"
        ? { kind, name: name.trim(), shortcut: shortcut.trim(), parts }
        : { kind, name: name.trim(), args: splitArgs(args), parts },
    );
    if (!added) return;
    setName("");
    setShortcut("");
    setArgs("");
    await refresh();
  });
  const remove = useAsyncAction(async (id: string) => {
    await sendTo?.remove(id);
    await refresh();
  });

  if (!sendTo) return null;
  const ready =
    name.trim() !== "" && parts.length > 0 && (kind === "command" || shortcut.trim() !== "");
  return (
    <SettingsSections>
      <SettingsSection
        title="Targets"
        description="Hand a page to a shortcut or a program on this computer, from its ••• menu: an invoice to your mail app, a note to a script. Kept on this device; nothing is sent over the network by Lydie."
      >
        {targets.length === 0 ? (
          <p className="text-sm text-gray-500">Nothing yet.</p>
        ) : (
          <ul className="flex flex-col gap-1" aria-label="Send to targets">
            {targets.map((target) => (
              <li
                key={target.id}
                className="flex items-center gap-3 rounded-lg border border-gray-950/8 px-3 py-2"
              >
                <div className="min-w-0 grow">
                  <div className="truncate text-sm font-medium text-gray-900">{target.name}</div>
                  <div className="truncate text-xs text-gray-500">
                    {target.kind === "shortcut" ? "Shortcut" : "Program"}:{" "}
                    {[target.target, ...target.args].join(" ")} ·{" "}
                    {target.parts.map(partLabel).join(", ")}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  isDisabled={remove.pending}
                  onPress={() => void remove.run(target.id)}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
      </SettingsSection>
      <SettingsSection
        title="Add"
        description="Lydie asks once before it keeps a shortcut or program, and runs it only when you choose it for a page."
      >
        <div className="flex max-w-md flex-col gap-3">
          {sendTo.shortcuts && (
            <RadioGroup
              label="Kind"
              orientation="horizontal"
              value={kind}
              onChange={(next) => setKind(next as "shortcut" | "command")}
            >
              <Radio value="shortcut">Shortcut</Radio>
              <Radio value="command">Program</Radio>
            </RadioGroup>
          )}
          <TextField label="Name" placeholder="Mail to client" value={name} onChange={setName} />
          {kind === "shortcut" ? (
            <TextField
              label="Shortcut"
              description="Its name in the Shortcuts app. The page's files are its input."
              value={shortcut}
              onChange={setShortcut}
            />
          ) : (
            <TextField
              label="Arguments"
              description="Optional. {pdf}, {json} and {markdown} stand for the files; without any, the files are the arguments. You pick the program next."
              placeholder="--attach {pdf}"
              value={args}
              onChange={setArgs}
            />
          )}
          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-gray-600">Send</span>
            {PARTS.map((part) => (
              <Checkbox
                key={part.id}
                isSelected={parts.includes(part.id)}
                onChange={(on) =>
                  setParts(
                    PARTS.map((p) => p.id).filter((id) =>
                      id === part.id ? on : parts.includes(id),
                    ),
                  )
                }
              >
                {part.label}
              </Checkbox>
            ))}
          </div>
          {add.error !== undefined && (
            <p role="alert" className="text-sm text-red-600">
              {message(add.error)}
            </p>
          )}
          <div>
            <Button
              size="sm"
              isPending={add.pending}
              isDisabled={!ready}
              onPress={() => void add.run()}
            >
              {kind === "shortcut" ? "Add shortcut…" : "Choose program…"}
            </Button>
          </div>
        </div>
      </SettingsSection>
    </SettingsSections>
  );
}
