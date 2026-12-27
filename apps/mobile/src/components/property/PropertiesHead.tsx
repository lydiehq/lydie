import type { PageHeadAction, PageHeadState } from "@lydie/contract/screens";
import { useEffect } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { Icon } from "@/components/Icon";
import { PropertyRow } from "@/components/property/PropertyRow";
import { ROW } from "@/components/RowSurface";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { useTheme } from "@/theme";

const LINE = 44;

type Props = {
  pageId: string;
  state: Pick<PageHeadState, "properties" | "more">;
  dispatch: (action: PageHeadAction) => void;
};

export function PropertiesHead({ pageId, state: { properties, more }, dispatch }: Props) {
  const { colors } = useTheme();
  const { fontScale } = useWindowDimensions();
  const height = Math.round(LINE * Math.max(1, fontScale));

  useEffect(() => {
    if (properties.length === 0) return;
    collectionProbeHooks()?.head({
      pageId,
      height: height * (properties.length + (more ? 1 : 0)),
      lines: properties.map(
        ({ name, values }) => `${name}: ${values.map((value) => value.text).join(", ")}`,
      ),
      more: more ? parseInt(more, 10) : 0,
      open(name) {
        const line = properties.find((each) => each.name === name);
        if (line) dispatch({ type: "pressProperty", property: line.id });
      },
    });
  });

  if (properties.length === 0 && !more) return null;
  return (
    <View>
      {properties.map((line) => (
        <PropertyRow
          key={line.id}
          pageId={pageId}
          line={line}
          dispatch={dispatch}
          height={height}
        />
      ))}
      {more ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={more}
          onPress={() => dispatch({ type: "showProperties" })}
          style={({ pressed }) => [
            styles.more,
            { minHeight: height },
            pressed && { backgroundColor: colors.pressed },
          ]}
        >
          <Icon
            name={{ ios: "chevron.down", android: "keyboard_arrow_down" }}
            size={13}
            weight="medium"
            color={colors.tertiary}
          />
          <Text style={[styles.moreText, { color: colors.secondary }]}>{more}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  more: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    marginHorizontal: -ROW.pad,
    paddingHorizontal: ROW.pad,
    borderRadius: ROW.radius,
    borderCurve: "continuous",
  },
  moreText: { fontSize: 15, lineHeight: 20 },
});
