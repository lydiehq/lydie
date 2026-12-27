import { sortable } from "@lydie/contract";
import type {
  DatabaseDefinition,
  DatabaseProperty,
  DatabaseView,
  FilterCondition,
  Sort,
} from "@lydie/contract";
import { countConditions } from "@lydie/contract/collection";
import { Stack } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { ConditionEditor } from "@/components/collection/ConditionEditor";
import { TYPE_SYMBOLS } from "@/components/collection/symbols";
import { PickHeading, PickNote, PickRow } from "@/components/property/PickList";
import {
  canFilter,
  conditionText,
  filterEntries,
  takesEntry,
  withEntry,
} from "@/core/collection-filter";
import { useNames } from "@/core/collection-hooks";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { saveForEveryone, viewChoices } from "@/core/collection-view";
import type { Personal } from "@/core/collection-view";
import { useCore } from "@/core/react";
import { useTheme } from "@/theme";

type Step =
  | { kind: "all" }
  | { kind: "pick-sort" }
  | { kind: "pick-filter" }
  // One property, from its name over a table's column.
  | { kind: "property"; id: string }
  // `index`: its place in the filter; the one after the last for a new one.
  | { kind: "condition"; index: number; propertyId: string };

type Props = {
  definition: DatabaseDefinition;
  saved: DatabaseView;
  view: DatabaseView;
  edited: boolean;
  // Without the right to change the view for everyone.
  readOnly: boolean;
  propertyId?: string;
};

export function FilterSheet(props: Props) {
  const { definition, saved, view, edited, readOnly, propertyId } = props;
  const core = useCore();
  const names = useNames();
  const first: Step = propertyId ? { kind: "property", id: propertyId } : { kind: "all" };
  const [step, setStep] = useState<Step>(first);
  const [saving, setSaving] = useState(false);
  const { properties } = definition;
  const { filter, sorts } = view.config;
  const entries = filterEntries(filter);
  const named = (id: string) => properties.find((p) => p.id === id);
  const change = (patch: Personal | null) => viewChoices(core.store).change(saved, patch);
  const save = () => {
    setSaving(true);
    return saveForEveryone(core, view)
      .catch(alertFailure("Could not save the view"))
      .finally(() => setSaving(false));
  };
  const sortBy = (id: string, direction: Sort["direction"]) => {
    const next = { propertyId: id, direction };
    const has = sorts.some((sort) => sort.propertyId === id);
    change({
      sorts: has ? sorts.map((sort) => (sort.propertyId === id ? next : sort)) : [...sorts, next],
    });
  };
  const unsort = (id: string) => change({ sorts: sorts.filter((s) => s.propertyId !== id) });
  const said = (entry: (typeof entries)[number]) =>
    entry.type === "condition"
      ? conditionText(entry, properties, names)
      : `Advanced filter, ${countConditions(entry) === 1 ? "1 rule" : `${countConditions(entry)} rules`}`;

  useEffect(() => {
    collectionProbeHooks()?.filter({
      lines: [
        ...sorts.map((s) => `${named(s.propertyId)?.name} ${s.direction}`),
        ...entries.map(said),
      ],
      change,
      save,
    });
  });

  const editing = step.kind === "condition" ? named(step.propertyId) : undefined;
  let content: ReactNode;
  if (step.kind === "condition" && editing) {
    const entry = entries[step.index];
    content = (
      <ConditionEditor
        key={step.index}
        property={editing}
        condition={entry?.type === "condition" ? entry : null}
        onChange={(condition: FilterCondition | null) =>
          change({ filter: withEntry(filter, step.index, condition) })
        }
      />
    );
  } else if (step.kind === "pick-sort") {
    content = (
      <Properties
        properties={properties.filter(
          (p) => sortable(p.type) && !sorts.some((s) => s.propertyId === p.id),
        )}
        onPick={(p) => {
          sortBy(p.id, "asc");
          setStep({ kind: "all" });
        }}
      />
    );
  } else if (step.kind === "pick-filter") {
    content = (
      <Properties
        properties={properties.filter(canFilter)}
        onPick={(p) => setStep({ kind: "condition", index: entries.length, propertyId: p.id })}
      />
    );
  } else if (step.kind === "property") {
    const property = named(step.id);
    const direction = sorts.find((s) => s.propertyId === step.id)?.direction;
    const at = entries.findIndex((e) => e.type === "condition" && e.propertyId === step.id);
    const order = (to: Sort["direction"]) =>
      direction === to ? unsort(step.id) : sortBy(step.id, to);
    content = property ? (
      <>
        {sortable(property.type) ? (
          <>
            <PickRow
              label="Sort ascending"
              icon={{ ios: "arrow.up", android: "arrow_upward" }}
              selected={direction === "asc"}
              onPress={() => order("asc")}
            />
            <PickRow
              label="Sort descending"
              icon={{ ios: "arrow.down", android: "arrow_downward" }}
              selected={direction === "desc"}
              onPress={() => order("desc")}
            />
          </>
        ) : null}
        {canFilter(property) && (at !== -1 || takesEntry(filter, property.id)) ? (
          <PickRow
            label={at === -1 ? "Filter" : said(entries[at]!)}
            icon={{ ios: "line.3.horizontal.decrease", android: "filter_list" }}
            onPress={() =>
              setStep({
                kind: "condition",
                index: at === -1 ? entries.length : at,
                propertyId: property.id,
              })
            }
          />
        ) : null}
      </>
    ) : null;
  } else {
    const title = properties[0]?.id ?? "";
    content = (
      <>
        <PickHeading>Filter</PickHeading>
        {entries.map((entry, index) => (
          <Entry
            // An entry is its place: nothing else tells two alike apart.
            key={index}
            label={said(entry)}
            onPress={
              entry.type === "condition" && named(entry.propertyId)
                ? () => setStep({ kind: "condition", index, propertyId: entry.propertyId })
                : undefined
            }
            onRemove={() => change({ filter: withEntry(filter, index, null) })}
          />
        ))}
        {takesEntry(filter, title) ? (
          <PickRow
            label="Add a filter"
            icon={{ ios: "plus", android: "add" }}
            onPress={() => setStep({ kind: "pick-filter" })}
          />
        ) : (
          <PickNote>This filter can only be added to on the desktop.</PickNote>
        )}
        <PickHeading>Sort</PickHeading>
        {sorts.map(({ propertyId: id, direction }) => (
          <Entry
            key={id}
            label={`${named(id)?.name ?? "A property that is gone"}, ${direction === "asc" ? "ascending" : "descending"}`}
            onPress={() => sortBy(id, direction === "asc" ? "desc" : "asc")}
            onRemove={() => unsort(id)}
          />
        ))}
        <PickRow
          label="Add a sort"
          icon={{ ios: "plus", android: "add" }}
          onPress={() => setStep({ kind: "pick-sort" })}
        />
        {edited ? (
          <>
            <PickHeading>Only you see these changes</PickHeading>
            {readOnly ? null : (
              <PickRow
                label="Save for everyone"
                icon={{ ios: "person.2", android: "group" }}
                onPress={() => {
                  if (!saving) void save();
                }}
              />
            )}
            <PickRow
              label="Reset"
              icon={{ ios: "arrow.uturn.backward", android: "undo" }}
              onPress={() => change(null)}
            />
          </>
        ) : null}
      </>
    );
  }

  const back = step.kind === "all" || step.kind === "property" ? null : first;
  return (
    <>
      <Stack.Screen
        options={{
          title:
            step.kind === "pick-sort"
              ? "Sort by"
              : step.kind === "pick-filter"
                ? "Filter by"
                : (editing?.name ??
                  (step.kind === "property" ? named(step.id)?.name : undefined) ??
                  "Filter and sort"),
        }}
      />
      {back ? (
        <Stack.Toolbar placement="left">
          <Stack.Toolbar.Button
            icon={Platform.OS === "ios" ? "chevron.left" : undefined}
            accessibilityLabel="Back"
            onPress={() => setStep(back)}
          >
            {Platform.OS === "ios" ? undefined : "Back"}
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      ) : null}
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.sheet}
      >
        {content}
      </ScrollView>
    </>
  );
}

type PropertiesProps = {
  properties: readonly DatabaseProperty[];
  onPick: (property: DatabaseProperty) => void;
};

function Properties({ properties, onPick }: PropertiesProps) {
  return properties.map((property) => (
    <PickRow
      key={property.id}
      label={property.name}
      icon={TYPE_SYMBOLS[property.type]}
      onPress={() => onPick(property)}
    />
  ));
}

type EntryProps = { label: string; onPress?: () => void; onRemove: () => void };

function Entry({ label, onPress, onRemove }: EntryProps) {
  const { colors } = useTheme();
  return (
    <View style={styles.entry}>
      <Pressable
        accessibilityRole={onPress ? "button" : "text"}
        disabled={!onPress}
        onPress={onPress}
        style={({ pressed }) => [styles.entryName, pressed && { backgroundColor: colors.pressed }]}
      >
        <Text numberOfLines={2} style={[styles.entryText, { color: colors.text }]}>
          {label}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Remove ${label}`}
        onPress={onRemove}
        style={styles.remove}
      >
        <SymbolView
          name={{ ios: "xmark", android: "close" }}
          size={14}
          weight="medium"
          tintColor={colors.secondary}
        />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { paddingBottom: 32 },
  entry: { flexDirection: "row", alignItems: "stretch" },
  entryName: { flex: 1, minHeight: 48, justifyContent: "center", paddingLeft: 20 },
  entryText: { fontSize: 17, lineHeight: 22, paddingVertical: 8 },
  remove: { width: 56, alignItems: "center", justifyContent: "center" },
});
