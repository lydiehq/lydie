// "Connect to a source…": pick a connector, give its settings, see the properties it adds.
import { useApp } from "@lydie/plugin-api";
import { useDatabase } from "@lydie/plugin-api/databases";
import { LINK_FIELD, resolveFields, sourceAvailable } from "@lydie/plugin-api/sources";
import type { SourceDef } from "@lydie/plugin-api/sources";
import { Button, Dialog, Heading, Modal, Radio, RadioGroup, TextField } from "@lydie/plugin-api/ui";
import { useState, useSyncExternalStore } from "react";

import { connectAndSync, errorText, runningLabel, subscribeRunning } from "./run.ts";
import { sourceById, SOURCES } from "./sources/index.ts";

export type ConnectProps = { databaseId: string; title: string };

// The properties the source would add: "Adds Cover, Author, Year, Genres and Pages."
function addsLine(names: readonly string[]): string {
  if (names.length === 0) return "Uses the properties the collection already has.";
  const last = names[names.length - 1]!;
  return `Adds ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${last}` : last}.`;
}

export function ConnectDialog({ close, props }: { close: () => void; props: unknown }) {
  const app = useApp();
  const { databaseId, title } = props as ConnectProps;
  const { definition } = useDatabase(databaseId);
  const current = definition?.database.config.source ?? null;
  const [picked, setPicked] = useState<string>(current?.connector ?? SOURCES[0]!.id);
  const [values, setValues] = useState<Record<string, string>>(current?.settings ?? {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Something already running for the collection (a sync); Connect waits for it.
  const running = useSyncExternalStore(subscribeRunning, () => runningLabel(databaseId));
  const source = sourceById(picked) ?? SOURCES[0]!;
  const adds = definition
    ? resolveFields(definition.properties, source.fields)
        .add.filter((p) => p.key !== LINK_FIELD.key)
        .map((p) => p.name)
    : [];
  const missing = source.settings.some((s) => s.required && !(values[s.key] ?? "").trim());

  // A promise chain, not try/catch: the React Compiler skips components with try blocks.
  const submit = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const settings = Object.fromEntries(
      source.settings.map((s) => [s.key, (values[s.key] ?? "").trim()] as const),
    );
    connectAndSync(app, databaseId, source, settings).then(close, (e: unknown) => {
      setError(errorText(e));
      setBusy(false);
    });
  };

  return (
    <Modal isOpen isDismissable onOpenChange={(open) => !open && close()} size="md">
      <Dialog aria-label="Connect to a source" className="flex flex-col gap-4 p-5">
        <div className="flex flex-col gap-1">
          <Heading slot="title" className="text-base font-medium text-gray-900">
            Connect “{title || "Untitled"}”
          </Heading>
          <p className="text-sm text-gray-600">
            Pages come from the source and stay yours: your own properties and notes are never
            changed, and nothing is deleted.
          </p>
        </div>
        <RadioGroup
          aria-label="Source"
          value={source.id}
          onChange={(id) => {
            setPicked(id);
            setError(null);
          }}
          className="flex flex-col gap-2"
        >
          {SOURCES.map((s) => (
            <SourceOption key={s.id} source={s} available={sourceAvailable(app, s)} />
          ))}
        </RadioGroup>
        {source.settings.map((s) => (
          <TextField
            key={`${source.id}:${s.key}`}
            label={s.label}
            {...(s.placeholder ? { placeholder: s.placeholder } : {})}
            {...(s.description ? { description: s.description } : {})}
            value={values[s.key] ?? ""}
            onChange={(v) => setValues((prev) => ({ ...prev, [s.key]: v }))}
            autoFocus
          />
        ))}
        <p className="text-xs text-gray-500" data-testid="connect-adds">
          {addsLine(adds)} {source.kind === "feed" ? "Syncs when you open the collection." : ""}
        </p>
        {running && !busy && (
          <p className="text-sm text-gray-600">{running} Connect once it is done.</p>
        )}
        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" size="sm" onPress={close}>
            Cancel
          </Button>
          <Button
            size="sm"
            onPress={submit}
            isPending={busy}
            isDisabled={
              missing || !sourceAvailable(app, source) || !definition || (running !== null && !busy)
            }
          >
            Connect
          </Button>
        </div>
      </Dialog>
    </Modal>
  );
}

function SourceOption({ source, available }: { source: SourceDef; available: boolean }) {
  return (
    <Radio value={source.id} isDisabled={!available} className="items-start">
      <span className="flex flex-col">
        <span className="text-sm text-gray-900">{source.name}</span>
        <span className="text-xs text-gray-500">
          {available ? source.description : `${source.description} In the desktop app.`}
        </span>
      </span>
    </Radio>
  );
}
