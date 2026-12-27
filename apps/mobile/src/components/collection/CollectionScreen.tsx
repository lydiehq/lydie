import type { DatabaseDefinition, GroupKey } from "@lydie/contract";
import { effectiveDefault, newMenuItems } from "@lydie/contract/collection";
import { queries } from "@lydie/store";
import * as Haptics from "expo-haptics";
import { Stack } from "expo-router";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Platform, ScrollView } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { CollectionBoard } from "@/components/collection/CollectionBoard";
import { CollectionCalendar } from "@/components/collection/CollectionCalendar";
import { CollectionChart } from "@/components/collection/CollectionChart";
import { CollectionList } from "@/components/collection/CollectionList";
import { CollectionTable } from "@/components/collection/CollectionTable";
import { ViewBar } from "@/components/collection/ViewBar";
import { Waiting } from "@/components/collection/Waiting";
import { sayWithoutText } from "@/components/say-without-text";
import { useOpenPage } from "@/components/use-open-page";
import { createRow } from "@/core/collection";
import { useAsking, useOpenView } from "@/core/collection-hooks";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { viewChoices } from "@/core/collection-view";
import { useCore, useLive } from "@/core/react";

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
  const { saved, view, edited, isLoading } = useOpenView(definition);
  const { me } = useAsking();
  const templates = useLive(queries.databaseTemplates(definition.database.id)).data;
  const [search, setSearch] = useState("");

  // A second tap while the first row is being made would make two.
  const creating = useRef(false);
  const newRow = (group?: GroupKey, templateId?: string | null) => {
    if (creating.current) return;
    creating.current = true;
    void Haptics.selectionAsync();
    const { id, created } = createRow(core, definition, {
      ...(view ? { view, edited, me } : {}),
      ...(group === undefined ? {} : { group }),
      ...(templateId === undefined ? {} : { templateId }),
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
        choose: (viewId) => viewChoices(core.store).choose(definition.database.id, viewId),
        newRow: (group) => newRow(group),
        search: (text) => setSearch(text),
      });
  });

  if (isLoading)
    return (
      <Waiting>
        <ScrollView contentInsetAdjustmentBehavior="automatic">{head}</ScrollView>
      </Waiting>
    );
  if (!view || !saved)
    return <ScrollView contentInsetAdjustmentBehavior="automatic">{head}</ScrollView>;

  const shown = {
    definition,
    view,
    edited,
    head: (
      <>
        {head}
        <ViewBar definition={definition} saved={saved} view={view} edited={edited} />
      </>
    ),
    search,
    onScrolled,
  };
  const onAdd = readOnly ? undefined : (group?: GroupKey) => newRow(group);
  const defaultTemplate = effectiveDefault(templates, definition.database.config.defaultTemplateId);
  const grouped = definition.properties.some((p) => p.id === view.config.groupBy?.propertyId);
  const newButton = readOnly ? null : (
    <Stack.Toolbar.Button
      icon={Platform.OS === "ios" ? "plus" : undefined}
      accessibilityLabel="New page in this collection"
      onPress={() => newRow()}
    >
      {Platform.OS === "ios" ? undefined : "New"}
    </Stack.Toolbar.Button>
  );
  const templateMenu =
    readOnly || templates.length === 0 ? null : (
      <Stack.Toolbar.Menu
        title="New from a template"
        accessibilityLabel="New page from a template"
        icon={Platform.OS === "ios" ? "doc.on.doc" : undefined}
      >
        {newMenuItems(templates, defaultTemplate).flatMap((item) => {
          // Templates are made and changed on the desktop.
          if (item.kind !== "blank" && item.kind !== "template") return [];
          const id = item.kind === "blank" ? null : item.id;
          return (
            <Stack.Toolbar.MenuAction
              key={id ?? "blank"}
              icon={Platform.OS === "ios" ? (id ? "doc.text" : "doc") : undefined}
              isOn={item.isDefault}
              onPress={() => newRow(undefined, id)}
            >
              {item.kind === "blank" ? "Empty page" : item.name}
            </Stack.Toolbar.MenuAction>
          );
        })}
      </Stack.Toolbar.Menu>
    );
  return (
    <>
      {/* Before the bars: the system fades what scrolls under them for the first native view. */}
      {view.type === "board" && grouped ? (
        <CollectionBoard key={view.id} {...shown} readOnly={readOnly} onAdd={onAdd} />
      ) : view.type === "calendar" ? (
        <CollectionCalendar key={view.id} {...shown} readOnly={readOnly} />
      ) : view.type === "chart" ? (
        <CollectionChart key={view.id} {...shown} />
      ) : view.type === "table" ? (
        <CollectionTable key={view.id} {...shown} readOnly={readOnly} onAdd={onAdd} />
      ) : (
        <CollectionList key={view.id} {...shown} readOnly={readOnly} onAdd={onAdd} />
      )}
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
          {templateMenu}
          {newButton}
        </Stack.Toolbar>
      ) : (
        <Stack.Toolbar placement="right">
          {templateMenu}
          {newButton}
        </Stack.Toolbar>
      )}
    </>
  );
}
