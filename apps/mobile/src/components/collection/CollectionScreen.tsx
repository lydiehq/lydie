import type { DatabaseDefinition, DatabaseView, ViewType } from "@lydie/contract";
import * as Haptics from "expo-haptics";
import { Stack } from "expo-router";
import { useEffect, useRef } from "react";
import type { ComponentProps, ReactNode } from "react";
import { Alert, Platform, ScrollView } from "react-native";

import { CollectionList } from "@/components/collection/CollectionList";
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

  // A second tap while the first row is being made would make two.
  const creating = useRef(false);
  const newRow = (inView: DatabaseView) => {
    if (creating.current) return;
    creating.current = true;
    void Haptics.selectionAsync();
    const { id, created } = createRow(core, definition, { viewId: inView.id });
    created
      .then(
        () => open(id, { isNew: true }),
        (error: unknown) =>
          Alert.alert(
            "Could not make a page",
            error instanceof Error ? error.message : String(error),
          ),
      )
      .finally(() => {
        creating.current = false;
      });
  };

  useEffect(() => {
    if (view) collectionProbeHooks()?.screen({ view, choose, newRow: () => newRow(view) });
  });

  if (isLoading) return null;
  return (
    <>
      {view ? (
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
          {readOnly ? null : (
            <Stack.Toolbar.Button
              icon={Platform.OS === "ios" ? "plus" : undefined}
              accessibilityLabel="New page in this collection"
              onPress={() => newRow(view)}
            >
              {Platform.OS === "ios" ? undefined : "New"}
            </Stack.Toolbar.Button>
          )}
        </Stack.Toolbar>
      ) : null}
      {view ? (
        <CollectionList definition={definition} view={view} head={head} onScrolled={onScrolled} />
      ) : (
        <ScrollView contentInsetAdjustmentBehavior="automatic">{head}</ScrollView>
      )}
    </>
  );
}
