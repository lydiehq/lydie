import { compareNames, useApp } from "@lydie/plugin-api";
import type { CommandInfo } from "@lydie/plugin-api";
import {
  Button,
  Input,
  SearchField,
  SettingsCard,
  SettingsCardEmpty,
  SettingsCardHeader,
  SettingsSection,
} from "@lydie/plugin-api/ui";
import { useEffect, useState } from "react";

import { bindingOf, conflictsOf, isUsableBinding, normaliseBinding } from "../shortcuts.ts";
import { GlobalShortcutCard } from "./GlobalShortcut.tsx";

// "confirm": the keys pressed are another command's; using them here takes them from it.
type Mode =
  | { kind: "idle"; problem: string | null }
  | { kind: "recording" }
  | { kind: "confirm"; binding: string; conflicts: CommandInfo[] };

const IDLE: Mode = { kind: "idle", problem: null };

function ShortcutRow({ command, commands }: { command: CommandInfo; commands: CommandInfo[] }) {
  const app = useApp();
  const [mode, setMode] = useState<Mode>(IDLE);
  const mac = app.formatKeybinding("Mod+K").startsWith("⌘");

  const assign = (binding: string, conflicts: CommandInfo[]) => {
    for (const other of conflicts) {
      const taken = normaliseBinding(binding);
      app.keymap.set(
        other.id,
        other.keybindings.filter((k) => normaliseBinding(k) !== taken),
      );
    }
    app.keymap.set(command.id, [binding]);
    setMode(IDLE);
  };
  const problem = mode.kind === "idle" ? mode.problem : null;

  return (
    <li className="flex flex-col gap-1 px-4 py-2" data-testid="shortcut-row">
      {/* On a phone the title takes its own line: with the three buttons it does not fit. */}
      <div className="flex items-center gap-3 text-sm max-md:flex-wrap max-md:gap-y-1">
        <span className="grow text-gray-800 max-md:basis-full">
          {command.title}
          {command.group && <span className="ml-2 text-xs text-gray-400">{command.group}</span>}
        </span>
        {mode.kind === "recording" ? (
          // Captures the next key press instead of taking text, sized like the button it replaces.
          <Input
            aria-label={`New shortcut for ${command.title}`}
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- recording starts on click
            autoFocus
            readOnly
            data-records-keys
            placeholder="Press keys…"
            onBlur={() => setMode((m) => (m.kind === "recording" ? IDLE : m))}
            onKeyDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (event.key === "Escape") return setMode(IDLE);
              const binding = bindingOf(event.nativeEvent, mac);
              if (!binding) return;
              if (!isUsableBinding(binding)) {
                setMode({
                  kind: "idle",
                  problem: "Add a modifier key (⌘, Ctrl, Alt or Shift), or use a function key.",
                });
                return;
              }
              const conflicts = conflictsOf(commands, binding, command.id);
              if (conflicts.length) setMode({ kind: "confirm", binding, conflicts });
              else assign(binding, []);
            }}
            size="sm"
            className="w-40 flex-none"
          />
        ) : (
          <Button
            size="sm"
            variant="secondary"
            aria-label={`Change shortcut for ${command.title}`}
            className="min-w-24"
            onPress={() => setMode({ kind: "recording" })}
          >
            {command.keybindings.length
              ? command.keybindings.map((k) => app.formatKeybinding(k)).join(", ")
              : "Not set"}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          onPress={() => {
            setMode(IDLE);
            app.keymap.set(command.id, []);
          }}
        >
          Clear
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onPress={() => {
            setMode(IDLE);
            app.keymap.set(command.id, null);
          }}
        >
          Reset
        </Button>
      </div>
      {problem && (
        <p role="alert" className="text-xs text-red-600">
          {problem}
        </p>
      )}
      {mode.kind === "confirm" && (
        <div role="alert" className="flex items-center gap-2 text-xs text-amber-800">
          <span className="grow">
            {app.formatKeybinding(mode.binding)} is already used by{" "}
            {mode.conflicts.map((c) => c.title).join(", ")}.
          </span>
          <Button
            size="xs"
            variant="secondary"
            onPress={() => assign(mode.binding, mode.conflicts)}
          >
            Use it here
          </Button>
          <Button size="xs" variant="ghost" onPress={() => setMode(IDLE)}>
            Cancel
          </Button>
        </div>
      )}
    </li>
  );
}

const byGroupThenTitle = (a: CommandInfo, b: CommandInfo) =>
  compareNames(a.group ?? "", b.group ?? "") || compareNames(a.title, b.title);

export function ShortcutsPage() {
  const app = useApp();
  const [filter, setFilter] = useState("");
  // In state: the React Compiler keeps what a call on `app` returned for as long as `app` is the same.
  const [all, setAll] = useState(() => app.commands());
  useEffect(() => app.keymap.subscribe(() => setAll(app.commands())), [app]);
  // A command that is not bindable still shows while it has a key, so an old binding can be cleared.
  const commands = all.filter((c) => c.bindable || c.keybindings.length > 0).sort(byGroupThenTitle);
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = commands.filter((c) => {
    const text =
      `${c.title} ${c.group ?? ""} ${c.keybindings.map((k) => app.formatKeybinding(k)).join(" ")}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  return (
    <SettingsSection
      title="Commands"
      description="Shortcuts are kept on this device. Click one and press the new keys."
    >
      <GlobalShortcutCard />
      <SettingsCard>
        <SettingsCardHeader
          title={
            <SearchField
              aria-label="Filter shortcuts"
              placeholder={`Filter ${commands.length} commands`}
              value={filter}
              onChange={setFilter}
              size="sm"
              className="w-64 max-w-full font-normal"
            />
          }
          actions={
            <Button
              size="sm"
              variant="secondary"
              onPress={async () => {
                if (
                  await app.confirm({
                    message: "Reset all shortcuts?",
                    detail: "Every command goes back to its default keys.",
                    confirmLabel: "Reset all",
                  })
                ) {
                  for (const c of commands) app.keymap.set(c.id, null);
                }
              }}
            >
              Reset all
            </Button>
          }
        />
        {shown.length === 0 ? (
          <SettingsCardEmpty>No commands match “{filter}”.</SettingsCardEmpty>
        ) : (
          <ul aria-label="Keyboard shortcuts" className="divide-y divide-gray-950/5">
            {shown.map((c) => (
              <ShortcutRow key={c.id} command={c} commands={commands} />
            ))}
          </ul>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
