import type { DatabaseDefinition, Document } from "@lydie/contract";
import { useRouter } from "expo-router";
import { useEffect } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { Icon } from "@/components/Icon";
import { PropertyRow } from "@/components/property/PropertyRow";
import { ROW } from "@/components/RowSurface";
import { useNames, useRow } from "@/core/collection-hooks";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { headProperties, valueParts } from "@/core/collection-row";
import { useTheme } from "@/theme";

const LINE = 44;

type Props = {
  // The collection the page is in.
  definition: DatabaseDefinition;
  page: Document;
  readOnly: boolean;
  // How many show at most, the rest being behind "more".
  limit?: number;
};

export function PropertiesHead({ definition, page, readOnly, limit }: Props) {
  const router = useRouter();
  const { colors } = useTheme();
  const { fontScale } = useWindowDimensions();
  const names = useNames();
  const row = useRow(definition, page);
  const { shown, more } = headProperties(definition, page, limit);
  const height = Math.round(LINE * Math.max(1, fontScale));

  useEffect(() => {
    collectionProbeHooks()?.head({
      pageId: page.id,
      height: height * (shown.length + (more > 0 ? 1 : 0)),
      lines: shown.map((property) => {
        const parts = valueParts(property, row, names);
        return `${property.name}: ${parts.map((part) => part.text).join(", ")}`;
      }),
      more,
      open(name) {
        const property = definition.properties.find((p) => p.name === name);
        if (property)
          router.push({ pathname: "/property", params: { page: page.id, property: property.id } });
      },
    });
  });

  if (shown.length === 0 && more === 0) return null;
  return (
    <View>
      {shown.map((property) => (
        <PropertyRow
          key={property.id}
          property={property}
          row={row}
          names={names}
          readOnly={readOnly}
          height={height}
        />
      ))}
      {more > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={more === 1 ? "1 more property" : `${more} more properties`}
          onPress={() => router.push({ pathname: "/properties", params: { page: page.id } })}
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
          <Text style={[styles.moreText, { color: colors.secondary }]}>
            {more === 1 ? "1 more property" : `${more} more properties`}
          </Text>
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
