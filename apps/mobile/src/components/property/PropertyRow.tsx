import type { DatabaseProperty, PropertyValue, ViewRow } from "@lydie/contract";
import { buttonLabel, isEditableType, rowValue } from "@lydie/contract/collection";
import { useRouter } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect, useState } from "react";
import {
  Linking,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { ValueParts } from "@/components/collection/ValueParts";
import { InlineValue } from "@/components/property/InlineValue";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { pressButton, setValue, valueParts } from "@/core/collection-row";
import type { Names } from "@/core/collection-row";
import { useCore } from "@/core/react";
import { useTheme } from "@/theme";

const INLINE = new Set<DatabaseProperty["type"]>(["text", "number", "url", "email", "phone"]);

const NAME_WIDTH = 112;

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
      <ValueParts parts={parts} size={15} wrap />
    ) : (
      <Text style={[styles.value, { color: colors.secondary }]}>Empty</Text>
    );
  let content = plain;
  if (type === "checkbox") {
    content = <CheckValue property={property} row={row} readOnly={readOnly} onWrite={write} />;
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
      <Text
        numberOfLines={1}
        style={[
          styles.name,
          { width: NAME_WIDTH * Math.min(fontScale, 1.4), color: colors.secondary },
        ]}
      >
        {name}
      </Text>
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
          <SymbolView
            name={{ ios: "arrow.up.right", android: "open_in_new" }}
            size={15}
            tintColor={colors.secondary}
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

type CheckProps = {
  property: DatabaseProperty;
  row: ViewRow;
  readOnly: boolean;
  onWrite: (value: PropertyValue) => Promise<boolean>;
};

function CheckValue({ property, row, readOnly, onWrite }: CheckProps) {
  const on = rowValue(property, row) === true;
  // Ahead of the store, or the switch would jump back until the value has been written.
  const [ahead, setAhead] = useState<{ from: boolean; to: boolean } | null>(null);
  const toggle = (to: boolean) => {
    setAhead({ from: on, to });
    void onWrite(to).then((written) => {
      if (!written) setAhead(null);
    });
  };
  useEffect(() => {
    collectionProbeHooks()?.field({ pageId: row.id, name: property.name, toggle });
  });
  return (
    <View style={styles.press}>
      <Switch
        accessibilityLabel={property.name}
        disabled={readOnly}
        value={ahead && ahead.from === on ? ahead.to : on}
        onValueChange={toggle}
      />
    </View>
  );
}

type ButtonProps = { property: DatabaseProperty; rowId: string; readOnly: boolean };

function ButtonValue({ property, rowId, readOnly }: ButtonProps) {
  const core = useCore();
  const { colors } = useTheme();
  const [pending, setPending] = useState(false);
  const label = buttonLabel(property);
  const off = readOnly || pending || !property.config.button?.actions.length;
  return (
    <View style={styles.press}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: off, busy: pending }}
        disabled={off}
        onPress={() => {
          setPending(true);
          pressButton(core, property.id, rowId)
            .catch(alertFailure(`“${label}” did not run`))
            .finally(() => setPending(false));
        }}
        style={({ pressed }) => [
          styles.button,
          { borderColor: colors.tertiary },
          (pressed || off) && styles.dimmed,
        ]}
      >
        <Text numberOfLines={1} style={[styles.value, { color: colors.text }]}>
          {label}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  name: { fontSize: 15, lineHeight: 20 },
  value: { fontSize: 15, lineHeight: 20 },
  press: { flex: 1, justifyContent: "center", alignItems: "flex-start", overflow: "hidden" },
  button: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  dimmed: { opacity: 0.5 },
});
