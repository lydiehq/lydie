import * as Haptics from "expo-haptics";
import { Stack } from "expo-router";
import { useRef } from "react";
import { Platform } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { PageHeaderTitle } from "@/components/PageHeaderTitle";
import { sayWithoutText } from "@/components/say-without-text";
import { useOpenPage } from "@/components/use-open-page";
import { newPageInside } from "@/core/page-actions";
import { useCore } from "@/core/react";

type Props = {
  id: string;
  // Undefined while it is read, or when there is no such page.
  title: string | undefined;
  // The page's own title has scrolled under the bar.
  titleGone?: boolean;
  // A page can be made in it from here. A collection has its own button, at the bottom.
  canAdd?: boolean;
};

// The bar of an open page.
export function PageBar({ id, title = "", titleGone = false, canAdd = false }: Props) {
  const core = useCore();
  const { open } = useOpenPage();
  // A second tap while the first page is being made would make two.
  const creating = useRef(false);
  const add = () => {
    if (creating.current) return;
    creating.current = true;
    void Haptics.selectionAsync();
    newPageInside(core, id)
      .then((made) => {
        open(made.id, { isNew: true });
        sayWithoutText(made);
      }, alertFailure("Could not make a page"))
      .finally(() => {
        creating.current = false;
      });
  };
  return (
    <>
      <Stack.Screen
        options={{
          // Not seen in the bar itself: the back button's menu names the screens by it.
          title,
          headerTitle: () => <PageHeaderTitle id={id} title={titleGone ? title : ""} />,
        }}
      />
      {canAdd ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon={Platform.OS === "ios" ? "plus" : undefined}
            accessibilityLabel="New page inside"
            onPress={add}
          >
            {Platform.OS === "ios" ? undefined : "New"}
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      ) : null}
    </>
  );
}
