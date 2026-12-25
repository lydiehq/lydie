import type { DatabaseDefinition, DatabaseView, GroupKey, ViewType } from "@lydie/contract";
import * as Haptics from "expo-haptics";
import { Stack } from "expo-router";
import { useEffect, useRef, useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import { Platform, ScrollView } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { CollectionBoard } from "@/components/collection/CollectionBoard";
import { CollectionCalendar } from "@/components/collection/CollectionCalendar";
import { CollectionChart } from "@/components/collection/CollectionChart";
import { CollectionList } from "@/components/collection/CollectionList";
import { sayWithoutText } from "@/components/say-without-text";
import { useOpenPage } from "@/components/use-open-page";
import { createRow } from "@/core/collection";
import { useOpenView } from "@/core/collection-hooks";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { useCore } from "@/core/react";

const VIEW_SYMBOLS: Record<ViewType, ComponentProps<typeof Stack.Toolbar.MenuAction>["icon"]> = {
  table: "tablecells",
  board: "rectangle.split.3x1",
  list: "list.bullet",
  calendar: "calendar",
  chart: "chart.bar",
};

type Props = {
  definition: DatabaseDefinition;
  head: ReactNode;
  // Without the right to change it: no new pages.
  readOnly?: boolean;
  onScrolled: (offset: number) => void;
};

export function CollectionScreen({ definition, head, readOnly = false, onScrolled }: Props) {
  const core = useCore();
  const { open } = useOpenPage();
  const { view, isLoading, choose } = useOpenView(definition);
  const [search, setSearch] = useState("");

  // A second tap while the first row is being made would make two.
  const creating = useRef(false);
  const newRow = (inView: DatabaseView, group?: GroupKey) => {
    if (creating.current) return;
    creating.current = true;
    void Haptics.selectionAsync();
    const { id, created } = createRow(core, definition, {
      viewId: inView.id,
      ...(group === undefined ? {} : { group }),
    });
    created
      .then((made) => {
        open(id, { isNew: true });
        sayWithoutText(made);
      }, alertFailure("Could not make a page"))
      .finally(() => {
        creating.current = false;
      });
  };

  useEffect(() => {
    if (view)
      collectionProbeHooks()?.screen({
        view,
        choose,
        newRow: (group) => newRow(view, group),
        search: (text) => setSearch(text),
      });
  });

  if (isLoading) return null;
  if (!view) return <ScrollView contentInsetAdjustmentBehavior="automatic">{head}</ScrollView>;

  const shown = {
    definition,
    view,
    head,
    search,
    onAdd: readOnly ? undefined : (group: GroupKey) => newRow(view, group),
  };
  const grouped = definition.properties.some((p) => p.id === view.config.groupBy?.propertyId);
  const newButton = readOnly ? null : (
    <Stack.Toolbar.Button
      icon={Platform.OS === "ios" ? "plus" : undefined}
      accessibilityLabel="New page in this collection"
      onPress={() => newRow(view)}
    >
      {Platform.OS === "ios" ? undefined : "New"}
    </Stack.Toolbar.Button>
  );
  return (
    <>
      <Stack.SearchBar
        placeholder="Search"
        hideWhenScrolling={false}
        obscureBackground={false}
        onChangeText={(event) => setSearch(event.nativeEvent.text.trim())}
        onCancelButtonPress={() => setSearch("")}
        onClose={() => setSearch("")}
      />
      {Platform.OS === "ios" ? (
        <Stack.Toolbar placement="bottom">
          <Stack.Toolbar.SearchBarSlot />
          <Stack.Toolbar.Spacer />
          {newButton}
        </Stack.Toolbar>
      ) : null}
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Menu
          title="Views"
          accessibilityLabel={`View: ${view.name}`}
          icon={Platform.OS === "ios" ? VIEW_SYMBOLS[view.type] : undefined}
        >
          {definition.views.map((each) => (
            <Stack.Toolbar.MenuAction
              key={each.id}
              icon={Platform.OS === "ios" ? VIEW_SYMBOLS[each.type] : undefined}
              isOn={each.id === view.id}
              onPress={() => choose(each.id)}
            >
              {each.name}
            </Stack.Toolbar.MenuAction>
          ))}
        </Stack.Toolbar.Menu>
        {Platform.OS === "ios" ? null : newButton}
      </Stack.Toolbar>
      {view.type === "board" && grouped ? (
        <CollectionBoard key={view.id} {...shown} readOnly={readOnly} />
      ) : view.type === "calendar" ? (
        <CollectionCalendar key={view.id} {...shown} readOnly={readOnly} onScrolled={onScrolled} />
      ) : view.type === "chart" ? (
        <CollectionChart key={view.id} {...shown} onScrolled={onScrolled} />
      ) : (
        <CollectionList {...shown} onScrolled={onScrolled} />
      )}
    </>
  );
}
