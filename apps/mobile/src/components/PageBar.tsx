import type { PageHeadAction, PageHeadState } from "@lydie/contract/screens";
import { Stack } from "expo-router";
import { Platform } from "react-native";

import { PageHeaderTitle } from "@/components/PageHeaderTitle";

type Props = {
  state: PageHeadState;
  dispatch: (action: PageHeadAction) => void;
  // The page's own title has scrolled under the bar.
  titleGone?: boolean;
};

// The bar of an open page.
export function PageBar({ state, dispatch, titleGone = false }: Props) {
  const { title, inside, canAddInside } = state;
  return (
    <>
      <Stack.Screen
        options={{
          // Not seen in the bar itself: the back button's menu names the screens by it.
          title,
          headerTitle: () =>
            inside === null ? null : (
              <PageHeaderTitle
                inside={inside}
                title={titleGone ? title : ""}
                onPress={() => dispatch({ type: "openMenu" })}
              />
            ),
        }}
      />
      {canAddInside ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon={Platform.OS === "ios" ? "plus" : undefined}
            accessibilityLabel="New page inside"
            onPress={() => dispatch({ type: "newPageInside" })}
          >
            {Platform.OS === "ios" ? undefined : "New"}
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      ) : null}
    </>
  );
}
