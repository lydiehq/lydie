import { compareNames, useApp, useBackend, useQuery, useWorkspace } from "@lydie/plugin-api";
import type { TransactionOps } from "@lydie/plugin-api";
import { CAPTURE_FIELDS, TypeIcon, useDatabase } from "@lydie/plugin-api/databases";
import type { CaptureType, ClipRule, DatabaseProperty } from "@lydie/plugin-api/databases";
import {
  AddRegular,
  Button,
  DownRegular,
  Menu,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  Select,
  SelectItem,
  SettingsCard,
  SettingsCardBlock,
  SettingsCardEmpty,
  SettingsRow,
  SettingsSection,
  SettingsSections,
  useAsyncAction,
} from "@lydie/plugin-api/ui";
import { useId, useState } from "react";

import {
  BY_NAME,
  choiceOf,
  CLIP_KINDS,
  destinationOf,
  fieldChip,
  fieldSummary,
  fieldTargets,
  isInbox,
  LEAVE_OUT,
  missingFields,
  ruleFor,
  withDestination,
  withField,
  withoutStaleFields,
} from "./clips-model.ts";
import type { ClipCollection, ClipsUpdate, FieldChoice } from "./clips-model.ts";
import { notifyError } from "./notify.ts";
import { uniqueTitles } from "./unique-titles.ts";

const INBOX = "inbox";
const NEW = "new";

export function ClipperSettingsPage() {
  const { workspaceId } = useWorkspace();
  const { data, isLoading, error } = useQuery("database.list", { workspaceId });
  const collections = data
    .filter((collection) => !isInbox(collection))
    .sort((a, b) => compareNames(a.title, b.title));
  return (
    <SettingsSections>
      <SettingsSection
        title="Where clips land"
        description="Each kind of clip can have a collection of its own. Everything else lands in the inbox."
      >
        <SettingsCard>
          {error ? (
            <SettingsCardEmpty role="alert">{error.message}</SettingsCardEmpty>
          ) : isLoading && data.length === 0 ? (
            <SettingsCardEmpty>Loading collections…</SettingsCardEmpty>
          ) : (
            (Object.keys(CLIP_KINDS) as CaptureType[]).map((type) => (
              <ClipKind
                key={type}
                type={type}
                collections={collections}
                destination={destinationOf(data, type)}
              />
            ))
          )}
        </SettingsCard>
      </SettingsSection>
    </SettingsSections>
  );
}

// Reads what it changes inside the transaction, so a change made before the last one shows here
// starts from it.
async function writeClips(tx: TransactionOps, { id, clips }: ClipsUpdate) {
  const { properties } = await tx.database.get({ id });
  const rules = withoutStaleFields(clips, properties);
  await tx.database.update({ id, clips: rules.length > 0 ? rules : null });
}

function ClipKind({
  type,
  collections,
  destination,
}: {
  type: CaptureType;
  collections: readonly ClipCollection[];
  destination: ClipCollection | null;
}) {
  const app = useApp();
  const backend = useBackend();
  const { workspaceId } = useWorkspace();
  const { label, about } = CLIP_KINDS[type];
  const selected = destination?.id ?? INBOX;
  const rule = destination && ruleFor(destination.config.clips ?? [], type);

  const send = async (tx: TransactionOps, targetId: string | null) => {
    const { databases } = await tx.database.list({ workspaceId });
    for (const update of withDestination(databases, type, targetId)) await writeClips(tx, update);
  };
  const sendToNew = async () => {
    const [title] = await uniqueTitles(backend, [label]);
    await backend.transaction(
      "New collection",
      async (tx) => {
        const { database } = await tx.database.create({ workspaceId, parentId: null, title });
        await tx.database.changeSchema({
          databaseId: database.id,
          add: CAPTURE_FIELDS[type].map((field) => ({ name: field.key, type: field.type })),
        });
        await send(tx, database.id);
      },
      { scope: app.historyScope() },
    );
  };
  const choose = useAsyncAction((key: string) =>
    (key === NEW
      ? sendToNew()
      : backend.transaction(
          "Change where clips land",
          (tx) => send(tx, key === INBOX ? null : key),
          { scope: app.historyScope() },
        )
    ).catch(notifyError(app, `Could not change where ${label.toLowerCase()} land`)),
  );

  return (
    <div>
      <SettingsRow label={label} description={about}>
        <Select
          aria-label={`${label} land in`}
          className="w-52"
          selectedKey={selected}
          onSelectionChange={(key) => {
            if (key !== null && key !== selected) void choose.run(String(key));
          }}
        >
          <SelectItem id={INBOX}>Inbox</SelectItem>
          {collections.map((collection) => {
            const title = collection.title || "Untitled";
            return (
              <SelectItem key={collection.id} id={collection.id} textValue={title}>
                <span className="max-w-38 truncate">{title}</span>
              </SelectItem>
            );
          })}
          <MenuSeparator />
          <SelectItem id={NEW}>New collection</SelectItem>
        </Select>
      </SettingsRow>
      {destination && rule && (
        <ClipFields key={destination.id} rule={rule} databaseId={destination.id} />
      )}
    </div>
  );
}

function ClipFields({ rule, databaseId }: { rule: ClipRule; databaseId: string }) {
  const app = useApp();
  const backend = useBackend();
  const { definition, error } = useDatabase(databaseId);
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const { type } = rule;
  const { label } = CLIP_KINDS[type];
  const properties = definition?.properties ?? [];
  const missing = missingFields(rule, properties).length;

  const setField = (key: string, choice: FieldChoice) => {
    backend
      .transaction(
        "Match clip field",
        async (tx) => {
          const { database } = await tx.database.get({ id: databaseId });
          const clips = withField(database.config.clips ?? [], type, key, choice);
          await writeClips(tx, { id: databaseId, clips });
        },
        { scope: app.historyScope() },
      )
      .catch(notifyError(app, `Could not change where ${key} goes`));
  };
  const addMissing = useAsyncAction(() =>
    backend
      .transaction(
        "Add properties",
        async (tx) => {
          const { database, properties: now } = await tx.database.get({ id: databaseId });
          const current = ruleFor(database.config.clips ?? [], type);
          const add = current ? missingFields(current, now) : [];
          if (add.length === 0) return;
          await tx.database.changeSchema({
            databaseId,
            add: add.map((field) => ({ name: field.key, type: field.type })),
          });
        },
        { scope: app.historyScope() },
      )
      .catch(notifyError(app, "Could not add the properties")),
  );

  return (
    <SettingsCardBlock className="pt-0 pb-3">
      <div className="flex min-h-5.5 flex-wrap items-center gap-x-1 text-xs text-gray-500">
        {definition ? (
          <>
            <span>{fieldSummary(rule, properties)}</span>
            <Button
              variant="ghost"
              size="xs"
              aria-label={`${open ? "Hide fields" : "Match fields"} for ${label.toLowerCase()}`}
              aria-expanded={open}
              aria-controls={open ? panelId : undefined}
              onPress={() => setOpen(!open)}
            >
              {open ? "Hide fields" : "Match fields"}
            </Button>
          </>
        ) : (
          <span>{error ? error.message : "Loading fields…"}</span>
        )}
      </div>
      {open && definition && (
        <div
          id={panelId}
          role="group"
          aria-label={`Fields of ${label.toLowerCase()}`}
          className="flex flex-col items-start gap-2 pt-2"
        >
          <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-6 gap-y-1">
            {CAPTURE_FIELDS[type].map(({ key }) => (
              <FieldRow
                key={key}
                name={key}
                rule={rule}
                properties={properties}
                onChange={(choice) => setField(key, choice)}
              />
            ))}
          </div>
          {missing > 0 && (
            <Button
              variant="ghost"
              size="xs"
              className="-ml-1.5"
              isDisabled={addMissing.pending}
              onPress={() => void addMissing.run()}
            >
              <AddRegular aria-hidden data-icon="inline-start" />
              {missing === 1 ? "Add 1 property" : `Add ${missing} properties`}
            </Button>
          )}
        </div>
      )}
    </SettingsCardBlock>
  );
}

function FieldRow({
  name,
  rule,
  properties,
  onChange,
}: {
  name: string;
  rule: ClipRule;
  properties: readonly DatabaseProperty[];
  onChange: (choice: FieldChoice) => void;
}) {
  const { label, property, selected } = fieldChip(rule, name, properties);
  return (
    <>
      <span className="text-xs text-gray-700">{name}</span>
      <MenuTrigger>
        <Button
          variant="ghost"
          size="xs"
          aria-label={`${name} goes to: ${label}`}
          className="max-w-full justify-self-start"
        >
          {property && (
            <TypeIcon type={property.type} aria-hidden className="size-3.5 text-gray-400" />
          )}
          <span className={`max-w-48 truncate ${property ? "" : "font-normal text-gray-500"}`}>
            {label}
          </span>
          <DownRegular aria-hidden data-icon="inline-end" className="text-gray-500" />
        </Button>
        <Menu
          aria-label={`${name} goes to`}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[selected]}
          onAction={(key) => {
            if (key !== selected) onChange(choiceOf(String(key)));
          }}
        >
          <MenuItem id={BY_NAME}>Match by name</MenuItem>
          <MenuSeparator />
          {fieldTargets(properties).map((p) => (
            <MenuItem key={p.id} id={p.id} textValue={p.name}>
              <span className="flex min-w-0 items-center gap-1.5">
                <TypeIcon type={p.type} aria-hidden className="size-3.5 shrink-0 text-gray-500" />
                <span className="max-w-60 truncate">{p.name}</span>
              </span>
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem id={LEAVE_OUT}>Leave out</MenuItem>
        </Menu>
      </MenuTrigger>
    </>
  );
}
