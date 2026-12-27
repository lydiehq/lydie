import type { DatabaseDefinition } from "@lydie/contract";
import { BLANK } from "@lydie/contract/screens";
import type { CollectionEffect } from "@lydie/contract/screens";
import * as Haptics from "expo-haptics";
import { Stack, useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { Platform, ScrollView } from "react-native";

import { CollectionBoard } from "@/components/collection/CollectionBoard";
import { CollectionCalendar } from "@/components/collection/CollectionCalendar";
import { CollectionChart } from "@/components/collection/CollectionChart";
import { CollectionList } from "@/components/collection/CollectionList";
import { CollectionTable } from "@/components/collection/CollectionTable";
import { ViewBar } from "@/components/collection/ViewBar";
import { Waiting } from "@/components/collection/Waiting";
import { useOpenPage } from "@/components/use-open-page";
import { useCollection } from "@/core/collection-hooks";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { toasts } from "@/core/toast";

type Props = {
  definition: DatabaseDefinition;
  head: ReactNode;
  // Without the right to change it: no new pages.
  readOnly?: boolean;
  onScrolled: (offset: number) => void;
};

// Draws the collection screen's State, says what is done on it, and does what it asks for.
export function CollectionScreen({ definition, head, readOnly = false, onScrolled }: Props) {
  const router = useRouter();
  const { prepare, open } = useOpenPage();
  const { state, screen } = useCollection(definition, !readOnly);
  const { dispatch } = screen;
  const { id: collection } = definition.database;
  const pager = useRef<((period: number) => void) | null>(null);

  const perform = (effect: CollectionEffect) => {
    switch (effect.type) {
      case "openPage":
        open(effect.page, { isNew: effect.isNew });
        return;
      case "preparePage":
        prepare(effect.page);
        return;
      case "editValue": {
        const { page, property } = effect;
        router.push({ pathname: "/property", params: { page, property } });
        return;
      }
      case "showViews":
        router.push({ pathname: "/collection-views", params: { collection } });
        return;
      case "showOptions": {
        const { view, property } = effect;
        const params = { collection, view, ...(property === null ? {} : { property }) };
        router.push({ pathname: "/collection-filter", params });
        return;
      }
      case "chooseColumn": {
        const { view, card: row, from } = effect;
        router.push({ pathname: "/move", params: { collection, view, row, from } });
        return;
      }
      case "scrollToPeriod":
        pager.current?.(effect.period);
        return;
      case "haptic":
        void Haptics.selectionAsync();
        return;
      case "toast": {
        const { message, detail, style } = effect;
        toasts.show({
          message,
          ...(detail === null ? {} : { detail }),
          ...(style === "error" ? { kind: "error" } : {}),
        });
      }
    }
  };
  useEffect(() => screen.onEffect(perform));

  const view = state.views.find(({ id }) => id === state.view);
  useEffect(() => {
    if (view)
      collectionProbeHooks()?.screen({
        view,
        choose: (viewId) => dispatch({ type: "openView", view: viewId }),
        newRow: (group) =>
          dispatch({
            type: "newPage",
            section: group === undefined ? null : JSON.stringify(group),
          }),
        search: (text) => dispatch({ type: "search", text }),
      });
  });

  if (state.phase === "loading")
    return (
      <Waiting>
        <ScrollView contentInsetAdjustmentBehavior="automatic">{head}</ScrollView>
      </Waiting>
    );
  if (!view) return <ScrollView contentInsetAdjustmentBehavior="automatic">{head}</ScrollView>;

  const { body, canAdd, templates } = state;
  const shown = {
    viewId: view.id,
    canEdit: canAdd,
    menu: state.record ? ("record" as const) : ("row" as const),
    dispatch,
    head: (
      <>
        {head}
        <ViewBar state={state} view={view} dispatch={dispatch} />
      </>
    ),
    onScrolled,
  };
  const newButton = canAdd ? (
    <Stack.Toolbar.Button
      icon={Platform.OS === "ios" ? "plus" : undefined}
      accessibilityLabel="New page in this collection"
      onPress={() => dispatch({ type: "newPage" })}
    >
      {Platform.OS === "ios" ? undefined : "New"}
    </Stack.Toolbar.Button>
  ) : null;
  const templateMenu =
    templates.length === 0 ? null : (
      <Stack.Toolbar.Menu
        title="New from a template"
        accessibilityLabel="New page from a template"
        icon={Platform.OS === "ios" ? "doc.on.doc" : undefined}
      >
        {templates.map(({ id, name, isDefault }) => (
          <Stack.Toolbar.MenuAction
            key={id}
            icon={Platform.OS === "ios" ? (id === BLANK ? "doc" : "doc.text") : undefined}
            isOn={isDefault}
            onPress={() => dispatch({ type: "newPage", template: id })}
          >
            {name}
          </Stack.Toolbar.MenuAction>
        ))}
      </Stack.Toolbar.Menu>
    );
  return (
    <>
      {/* Before the bars: the system fades what scrolls under them for the first native view. */}
      {body.kind === "board" ? (
        <CollectionBoard key={view.id} {...shown} body={body} />
      ) : body.kind === "calendar" ? (
        <CollectionCalendar key={view.id} {...shown} body={body} pager={pager} />
      ) : body.kind === "chart" ? (
        <CollectionChart key={view.id} {...shown} body={body} />
      ) : body.kind === "table" ? (
        <CollectionTable key={view.id} {...shown} body={body} />
      ) : body.kind === "list" ? (
        <CollectionList key={view.id} {...shown} body={body} />
      ) : null}
      <Stack.SearchBar
        placeholder="Search"
        hideWhenScrolling={false}
        obscureBackground={false}
        onChangeText={(event) => dispatch({ type: "search", text: event.nativeEvent.text })}
        onCancelButtonPress={() => dispatch({ type: "search", text: "" })}
        onClose={() => dispatch({ type: "search", text: "" })}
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
