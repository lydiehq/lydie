import type {
  ViewOptionsAction,
  ViewOptionsEffect,
  ViewOptionsOpen,
  ViewOptionsPage,
} from "@lydie/contract/screens";
import { Stack } from "expo-router";
import { useEffect } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { Arranged } from "@/components/collection/Arranged";
import { ConditionEditor } from "@/components/collection/ConditionEditor";
import { GroupEditor } from "@/components/collection/GroupEditor";
import { TYPE_SYMBOLS } from "@/components/collection/symbols";
import { showToast, unhandled, useEffects } from "@/components/effects";
import { Icon } from "@/components/Icon";
import { PickHeading, PickNote, PickRow } from "@/components/property/PickList";
import { ROW } from "@/components/RowSurface";
import { useViewOptions } from "@/core/collection-hooks";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { changeView } from "@/core/collection-view";
import { useCore } from "@/core/react";
import { useTheme } from "@/theme";

type Dispatch = (action: ViewOptionsAction) => void;

export function FilterSheet({ open }: { open: ViewOptionsOpen }) {
  const core = useCore();
  const { state, screen } = useViewOptions(open);
  const { dispatch } = screen;
  const { title, canGoBack, page, edited } = state;

  const perform = (effect: ViewOptionsEffect) => {
    switch (effect.type) {
      case "toast":
        showToast(effect);
        return;
      default:
        unhandled(effect.type);
    }
  };
  useEffects(screen, perform);

  useEffect(() => {
    if (page?.kind === "all")
      collectionProbeHooks()?.filter({
        lines: [
          ...page.sorts.map((sort) => `${sort.name} ${sort.direction}`),
          ...page.filters.map((filter) => filter.label),
        ],
        change: (patch) => changeView(core, open, patch),
        save: () => dispatch({ type: "saveView" }),
      });
  });

  if (!page) return state.message ? <PickNote>{state.message}</PickNote> : null;
  return (
    <>
      <Stack.Screen options={{ title }} />
      {canGoBack ? (
        <Stack.Toolbar placement="left">
          <Stack.Toolbar.Button
            icon={Platform.OS === "ios" ? "chevron.left" : undefined}
            accessibilityLabel="Back"
            onPress={() => dispatch({ type: "goBack" })}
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
        <Page page={page} dispatch={dispatch} />
        {page.kind === "all" && edited ? (
          <>
            <PickHeading>Only you see these changes</PickHeading>
            {edited.canSave ? (
              <PickRow
                label="Save for everyone"
                icon={{ ios: "person.2", android: "group" }}
                onPress={() => dispatch({ type: "saveView" })}
              />
            ) : null}
            <PickRow
              label="Reset"
              icon={{ ios: "arrow.uturn.backward", android: "undo" }}
              onPress={() => dispatch({ type: "resetView" })}
            />
          </>
        ) : null}
      </ScrollView>
    </>
  );
}

function Page({ page, dispatch }: { page: ViewOptionsPage; dispatch: Dispatch }) {
  switch (page.kind) {
    case "condition":
      return <ConditionEditor key={page.key} page={page} dispatch={dispatch} />;
    case "columns":
      return (
        <Arranged
          entries={page.columns}
          onShow={(property, shown) => dispatch({ type: "showColumn", property, shown })}
          onStep={(property, by) => dispatch({ type: "stepColumn", property, by })}
        />
      );
    case "grouping":
      return <GroupEditor page={page} dispatch={dispatch} />;
    case "properties":
      return page.properties.map(({ id, name, type }) => (
        <PickRow
          key={id}
          label={name}
          icon={TYPE_SYMBOLS[type]}
          onPress={() => dispatch({ type: "pickProperty", property: id })}
        />
      ));
    case "property":
      return <OneProperty page={page} dispatch={dispatch} />;
    case "all":
      return <All page={page} dispatch={dispatch} />;
  }
}

type PageOf<K extends ViewOptionsPage["kind"]> = {
  page: Extract<ViewOptionsPage, { kind: K }>;
  dispatch: Dispatch;
};

function OneProperty({ page: { canSort, sorted, filter }, dispatch }: PageOf<"property">) {
  return (
    <>
      {canSort ? (
        <>
          <PickRow
            label="Sort ascending"
            icon={{ ios: "arrow.up", android: "arrow_upward" }}
            selected={sorted === "asc"}
            onPress={() => dispatch({ type: "sortProperty", direction: "asc" })}
          />
          <PickRow
            label="Sort descending"
            icon={{ ios: "arrow.down", android: "arrow_downward" }}
            selected={sorted === "desc"}
            onPress={() => dispatch({ type: "sortProperty", direction: "desc" })}
          />
        </>
      ) : null}
      {filter ? (
        <PickRow
          label={filter}
          icon={{ ios: "line.3.horizontal.decrease", android: "filter_list" }}
          onPress={() => dispatch({ type: "filterProperty" })}
        />
      ) : null}
    </>
  );
}

function All({ page, dispatch }: PageOf<"all">) {
  const { filters, canAddFilter, filterNote, sorts, properties, grouping } = page;
  return (
    <>
      <PickHeading>Filter</PickHeading>
      {filters.map(({ index, label, editable }) => (
        <Entry
          key={index}
          label={label}
          onPress={editable ? () => dispatch({ type: "openFilter", index }) : undefined}
          onRemove={() => dispatch({ type: "removeFilter", index })}
        />
      ))}
      {canAddFilter ? (
        <PickRow
          label="Add a filter"
          icon={{ ios: "plus", android: "add" }}
          onPress={() => dispatch({ type: "addFilter" })}
        />
      ) : null}
      {filterNote ? <PickNote>{filterNote}</PickNote> : null}
      <PickHeading>Sort</PickHeading>
      {sorts.map(({ property, label }) => (
        <Entry
          key={property}
          label={label}
          onPress={() => dispatch({ type: "turnSort", property })}
          onRemove={() => dispatch({ type: "removeSort", property })}
        />
      ))}
      <PickRow
        label="Add a sort"
        icon={{ ios: "plus", android: "add" }}
        onPress={() => dispatch({ type: "addSort" })}
      />
      {properties ? (
        <>
          <PickHeading>Show</PickHeading>
          <PickRow
            label={properties}
            icon={{ ios: "eye", android: "visibility" }}
            onPress={() => dispatch({ type: "openColumns" })}
          />
        </>
      ) : null}
      {grouping ? (
        <PickRow
          label={grouping}
          icon={{ ios: "square.stack.3d.up", android: "stacks" }}
          onPress={() => dispatch({ type: "openGrouping" })}
        />
      ) : null}
    </>
  );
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
        style={({ pressed }) => [
          styles.entryName,
          pressed && { backgroundColor: colors.rowPressed },
        ]}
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
        <Icon
          name={{ ios: "xmark", android: "close" }}
          size={14}
          weight="medium"
          color={colors.secondary}
        />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { paddingBottom: 32 },
  entry: { flexDirection: "row", alignItems: "stretch", paddingHorizontal: ROW.inset },
  entryName: {
    flex: 1,
    minHeight: 48,
    justifyContent: "center",
    paddingLeft: ROW.pad,
    borderRadius: ROW.radius,
    borderCurve: "continuous",
  },
  entryText: { fontSize: 17, lineHeight: 22, paddingVertical: 8 },
  remove: { width: 56, alignItems: "center", justifyContent: "center" },
});
