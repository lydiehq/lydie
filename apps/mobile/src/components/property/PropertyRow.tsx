import type { PagePropertiesAction, PropertyLine } from "@lydie/contract/screens";
import { useEffect } from "react";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { CheckMark } from "@/components/collection/CheckMark";
import { TYPE_SYMBOLS } from "@/components/collection/symbols";
import { ValueParts } from "@/components/collection/ValueParts";
import { Icon } from "@/components/Icon";
import { ButtonFace } from "@/components/property/ButtonFace";
import { InlineValue } from "@/components/property/InlineValue";
import { ROW } from "@/components/RowSurface";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { useTheme } from "@/theme";

const NAME_WIDTH = 128;

type Props = {
  pageId: string;
  line: PropertyLine;
  dispatch: (action: PagePropertiesAction) => void;
  // The least it takes; it grows while a text is being edited.
  height: number;
};

export function PropertyRow({ pageId, line, dispatch, height }: Props) {
  const { colors } = useTheme();
  const { fontScale } = useWindowDimensions();
  const { id, name, type, edit, checked, enabled, link } = line;
  const text = line.values.map((value) => value.text).join(", ");
  const press = () => dispatch({ type: "pressProperty", property: id });
  useEffect(() => {
    if (edit === "toggle")
      collectionProbeHooks()?.field({
        pageId,
        name,
        toggle: (on) => on !== checked && press(),
      });
  });

  let content: ReactNode =
    line.values.length > 0 ? (
      <ValueParts parts={line.values} size={15} wrap strong />
    ) : (
      <Text style={[styles.value, { color: colors.tertiary }]}>Empty</Text>
    );
  if (edit === "toggle") {
    content = (
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel={name}
        accessibilityState={{ checked, disabled: !enabled }}
        disabled={!enabled}
        onPress={press}
        style={[styles.press, { minHeight: height }]}
      >
        <CheckMark on={checked} />
      </Pressable>
    );
  } else if (edit === "run") {
    content = (
      <ButtonFace label={line.button ?? name} enabled={enabled} busy={line.busy} onPress={press} />
    );
  } else if (edit === "type") {
    content = (
      <InlineValue
        key={pageId}
        pageId={pageId}
        name={name}
        type={type}
        text={line.text}
        shown={text}
        onWrite={(typed) => dispatch({ type: "writeProperty", property: id, text: typed })}
      />
    );
  } else if (edit === "open") {
    content = (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${name}: ${text || "Empty"}`}
        onPress={press}
        style={({ pressed }) => [
          styles.press,
          { minHeight: height },
          pressed && { backgroundColor: colors.pressed },
        ]}
      >
        {content}
      </Pressable>
    );
  }
  return (
    <View style={[styles.row, { minHeight: height }]}>
      <View style={[styles.label, { width: NAME_WIDTH * Math.min(fontScale, 1.4) }]}>
        <Icon name={TYPE_SYMBOLS[type]} size={15} color={colors.tertiary} />
        <Text numberOfLines={1} style={[styles.name, { color: colors.secondary }]}>
          {name}
        </Text>
      </View>
      {content}
      {link ? (
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={`Open ${name}`}
          hitSlop={8}
          onPress={() => dispatch({ type: "openAddress", property: id })}
        >
          <Icon
            name={{ ios: "arrow.up.right", android: "open_in_new" }}
            size={15}
            color={colors.secondary}
          />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  label: { flexDirection: "row", alignItems: "center", gap: 7 },
  name: { flexShrink: 1, fontSize: 15, lineHeight: 20 },
  value: { fontSize: 15, lineHeight: 20 },
  press: {
    flex: 1,
    justifyContent: "center",
    alignItems: "flex-start",
    overflow: "hidden",
    // The words stay in their column; the shape stands out of it.
    marginLeft: -8,
    paddingHorizontal: 8,
    borderRadius: ROW.radius,
    borderCurve: "continuous",
  },
});
