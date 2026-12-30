import { useApp, useBackend, useQuery, useWorkspace } from "@lydie/plugin-api";
import type { TransactionOps } from "@lydie/plugin-api";
import { CAPTURE_FIELDS, CAPTURE_TYPES, TypeIcon, useDatabase } from "@lydie/plugin-api/databases";
import type {
  CaptureField,
  CaptureType,
  ClipRule,
  DatabaseDefinition,
  DatabaseProperty,
} from "@lydie/plugin-api/databases";
import {
  AddRegular,
  ArrowRightRegular,
  Button,
  Dialog,
  Heading,
  Modal,
  Select,
  SelectItem,
  Switch,
} from "@lydie/plugin-api/ui";
import { useState } from "react";

import {
  AUTOMATIC,
  choiceOf,
  CLIP_LABELS,
  fieldSelect,
  fieldTargets,
  LEAVE_OUT,
  missingFields,
  ruleFor,
  takenElsewhere,
  withField,
  withoutStaleFields,
  withType,
} from "./clips-model.ts";
import type { FieldChoice } from "./clips-model.ts";

export type ClipsProps = { databaseId: string };

export function ClipsDialog({ close, props }: { close: () => void; props: unknown }) {
  const { databaseId } = props as ClipsProps;
  const { definition } = useDatabase(databaseId);
  return (
    <Modal isOpen isDismissable onOpenChange={(open) => !open && close()} size="xl">
      <Dialog aria-label="Web clips" className="flex max-h-[85vh] flex-col overflow-hidden">
        {definition ? (
          <Clips definition={definition} close={close} />
        ) : (
          <p className="p-5 text-sm text-gray-500">Loading…</p>
        )}
      </Dialog>
    </Modal>
  );
}

// Reads the rules in the transaction that writes them: a second change made before the first one
// shows here then starts from it.
async function updateClips(
  tx: TransactionOps,
  id: string,
  change: (rules: ClipRule[]) => ClipRule[],
) {
  const { database, properties } = await tx.database.get({ id });
  const clips = change(withoutStaleFields(database.config.clips ?? [], properties));
  await tx.database.update({ id, clips: clips.length > 0 ? clips : null });
}

function Clips({ definition, close }: { definition: DatabaseDefinition; close: () => void }) {
  const app = useApp();
  const backend = useBackend();
  const { workspaceId } = useWorkspace();
  const { data: collections } = useQuery("database.list", { workspaceId });
  const [error, setError] = useState<string | null>(null);
  const { database, properties } = definition;
  const rules = database.config.clips ?? [];
  const elsewhere = takenElsewhere(collections, database.id);

  const write = (label: string, fn: (tx: TransactionOps) => Promise<void>) => {
    setError(null);
    backend
      .transaction(label, fn, { scope: app.historyScope() })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };
  const setType = (type: CaptureType, on: boolean) =>
    write(on ? "Turn on web clips" : "Turn off web clips", async (tx) => {
      if (on) {
        const { databases } = await tx.database.list({ workspaceId });
        for (const other of databases) {
          if (other.id === database.id || !ruleFor(other.config.clips ?? [], type)) continue;
          await updateClips(tx, other.id, (list) => withType(list, type, false));
        }
      }
      await updateClips(tx, database.id, (list) => withType(list, type, on));
    });
  const setField = (type: CaptureType, key: string, choice: FieldChoice) =>
    write("Change web clip field", (tx) =>
      updateClips(tx, database.id, (list) => withField(list, type, key, choice)),
    );
  const addMissing = (type: CaptureType) =>
    write("Add properties", async (tx) => {
      const current = await tx.database.get({ id: database.id });
      const rule = ruleFor(current.database.config.clips ?? [], type);
      const missing = rule ? missingFields(rule, current.properties) : [];
      if (missing.length === 0) return;
      await tx.database.changeSchema({
        databaseId: database.id,
        add: missing.map((field) => ({ name: field.key, type: field.type })),
      });
    });

  return (
    <>
      <div className="flex flex-col gap-1 px-5 pt-5 pb-3">
        <Heading slot="title" className="text-base font-medium text-gray-900">
          Web clips
        </Heading>
        <p className="text-sm text-gray-600">
          Pages saved with the web clipper land in the inbox. Turn on a type and those land here
          instead.
        </p>
      </div>
      <div className="flex min-h-0 flex-col gap-1 overflow-y-auto px-5 pb-3">
        {CAPTURE_TYPES.map((type) => {
          const rule = ruleFor(rules, type);
          const taker = elsewhere.get(type);
          return (
            <section key={type} aria-label={CLIP_LABELS[type]} className="flex flex-col">
              <div className="flex min-h-8 items-center gap-3">
                <Switch
                  className="shrink-0"
                  isSelected={rule !== undefined}
                  onChange={(on) => setType(type, on)}
                >
                  {CLIP_LABELS[type]}
                </Switch>
                {taker && (
                  <span className="min-w-0 truncate text-xs text-gray-500">
                    Now in {taker.title || "Untitled"}
                  </span>
                )}
              </div>
              {rule && (
                <Fields
                  rule={rule}
                  properties={properties}
                  onChange={(key, choice) => setField(type, key, choice)}
                  onAddMissing={() => addMissing(type)}
                />
              )}
            </section>
          );
        })}
      </div>
      <div className="flex items-center gap-2 border-t border-gray-950/6 px-5 py-3">
        <p className="grow text-sm text-gray-600" role={error ? "status" : undefined}>
          {error}
        </p>
        <Button variant="secondary" onPress={close}>
          Done
        </Button>
      </div>
    </>
  );
}

function Fields({
  rule,
  properties,
  onChange,
  onAddMissing,
}: {
  rule: ClipRule;
  properties: readonly DatabaseProperty[];
  onChange: (key: string, choice: FieldChoice) => void;
  onAddMissing: () => void;
}) {
  const missing = missingFields(rule, properties).length;
  return (
    <div className="flex flex-col gap-1 pt-1 pb-3 pl-9.5">
      {CAPTURE_FIELDS[rule.type].map((field) => (
        <FieldRow
          key={field.key}
          field={field}
          rule={rule}
          properties={properties}
          onChange={(choice) => onChange(field.key, choice)}
        />
      ))}
      {missing > 0 && (
        <Button variant="ghost" size="sm" className="mt-1 self-start" onPress={onAddMissing}>
          <AddRegular data-icon="inline-start" />
          {missing === 1 ? "Add 1 property" : `Add ${missing} properties`}
        </Button>
      )}
    </div>
  );
}

function FieldRow({
  field,
  rule,
  properties,
  onChange,
}: {
  field: CaptureField;
  rule: ClipRule;
  properties: readonly DatabaseProperty[];
  onChange: (choice: FieldChoice) => void;
}) {
  const { selected, automatic } = fieldSelect(rule, field.key, properties);
  return (
    <div className="flex items-center gap-2">
      <span className="w-24 shrink-0 truncate text-sm text-gray-700">{field.key}</span>
      <ArrowRightRegular aria-hidden className="size-3.5 shrink-0 text-gray-400" />
      <Select
        aria-label={field.key}
        size="sm"
        className="min-w-0 grow"
        selectedKey={selected}
        placeholder="(deleted property)"
        onSelectionChange={(key) => {
          if (key !== null && key !== selected) onChange(choiceOf(String(key)));
        }}
      >
        <SelectItem id={AUTOMATIC}>{automatic}</SelectItem>
        {fieldTargets(properties).map((p) => (
          <SelectItem key={p.id} id={p.id} textValue={p.name}>
            <span className="flex items-center gap-1.5">
              <TypeIcon type={p.type} aria-hidden className="size-3.5 text-gray-500" />
              {p.name}
            </span>
          </SelectItem>
        ))}
        <SelectItem id={LEAVE_OUT}>Leave out</SelectItem>
      </Select>
    </div>
  );
}
