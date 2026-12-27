import type { DatabaseProperty, PropertyValue, ViewRow } from "@lydie/contract";
import { isEditableType, rowValue } from "@lydie/contract/collection";
import { useRouter } from "expo-router";
import { useEffect } from "react";
import { Linking, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { CheckMark } from "@/components/collection/CheckMark";
import { TYPE_SYMBOLS } from "@/components/collection/symbols";
import { ValueParts } from "@/components/collection/ValueParts";
import { Icon } from "@/components/Icon";
import { ButtonValue } from "@/components/property/ButtonValue";
import { InlineValue } from "@/components/property/InlineValue";
import { useCheck } from "@/components/property/use-check";
import { ROW } from "@/components/RowSurface";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { setValue, valueParts } from "@/core/collection-row";
import type { Names } from "@/core/collection-row";
import { useCore } from "@/core/react";
import { useTheme } from "@/theme";

const INLINE = new Set<DatabaseProperty["type"]>(["text", "number", "url", "email", "phone"]);

const NAME_WIDTH = 128;

type Props = {
  property: DatabaseProperty;
  row: ViewRow;
  names: Names;
  readOnly: boolean;
  // The least it takes; it grows while a text is being edited.
  height: number;
};

export function PropertyRow({ property, row, names, readOnly, height }: Props) {
  const core = useCore();
  const router = useRouter();
  const { colors } = useTheme();
  const { fontScale } = useWindowDimensions();
  const { type, name } = property;
  const value = rowValue(property, row);
  const parts = valueParts(property, row, names);
  const text = parts.map((part) => part.text).join(", ");
  const editable = !readOnly && isEditableType(type) && type !== "files";
  const write = (next: PropertyValue) =>
    setValue(core, property, row.id, next).then(
      () => true,
      (error: unknown) => {
        alertFailure(`Could not change ${name}`)(error);
        return false;
      },
    );

  const plain =
    parts.length > 0 ? (
      <ValueParts parts={parts} size={15} wrap strong />
    ) : (
      <Text style={[styles.value, { color: colors.tertiary }]}>Empty</Text>
    );
  let content = plain;
  if (type === "checkbox") {
    content = <CheckValue property={property} row={row} readOnly={readOnly} height={height} />;
  } else if (type === "button") {
    content = <ButtonValue property={property} rowId={row.id} readOnly={readOnly} />;
  } else if (editable && INLINE.has(type)) {
    content = (
      <InlineValue
        key={row.id}
        pageId={row.id}
        property={property}
        value={value}
        shown={text}
        onWrite={write}
      />
    );
  } else if (editable) {
    content = (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${name}: ${text || "Empty"}`}
        onPress={() =>
          router.push({ pathname: "/property", params: { page: row.id, property: property.id } })
        }
        style={({ pressed }) => [
          styles.press,
          { minHeight: height },
          pressed && { backgroundColor: colors.pressed },
        ]}
      >
        {plain}
      </Pressable>
    );
  }
  const address = addressOf(type, value);
  return (
    <View style={[styles.row, { minHeight: height }]}>
      <View style={[styles.label, { width: NAME_WIDTH * Math.min(fontScale, 1.4) }]}>
        <Icon name={TYPE_SYMBOLS[type]} size={15} color={colors.tertiary} />
        <Text numberOfLines={1} style={[styles.name, { color: colors.secondary }]}>
          {name}
        </Text>
      </View>
      {content}
      {address ? (
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={`Open ${name}`}
          hitSlop={8}
          onPress={() => {
            Linking.openURL(address).catch(alertFailure(`Could not open ${name}`));
          }}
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

function addressOf(type: DatabaseProperty["type"], value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const text = value.trim();
  if (type === "email") return `mailto:${text}`;
  if (type === "phone") return `tel:${text.replace(/\s+/g, "")}`;
  // Only web addresses: a value can come from anywhere, and another scheme opens another app.
  if (type === "url") return /^https?:\/\//i.test(text) ? text : `https://${text}`;
  return null;
}

type CheckProps = { property: DatabaseProperty; row: ViewRow; readOnly: boolean; height: number };

function CheckValue({ property, row, readOnly, height }: CheckProps) {
  const { on, set } = useCheck(property, row);
  useEffect(() => {
    collectionProbeHooks()?.field({ pageId: row.id, name: property.name, toggle: set });
  });
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={property.name}
      accessibilityState={{ checked: on, disabled: readOnly }}
      disabled={readOnly}
      onPress={() => set(!on)}
      style={[styles.press, { minHeight: height }]}
    >
      <CheckMark on={on} />
    </Pressable>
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
