import type { ReactNode } from "react";
import { Pressable, StyleSheet } from "react-native";
import type { PressableProps, StyleProp, ViewStyle } from "react-native";

import { useTheme } from "@/theme";

// The desktop sidebar's item (8 px beside the list, radius 8 on a 30 px row, 2 px between rows) at the
// height a finger needs. A list pads its content by `inset`; a row's content starts `pad` into its shape,
// so words above the rows that line up with them start at `inset + pad`.
export const ROW = {
  inset: 8,
  pad: 12,
  radius: 12,
  height: 44,
  space: 2,
  gap: 10,
  indent: 16,
  // Deeper rows stand under each other: the title needs the width more.
  deepest: 6,
} as const;

// How far into its shape a row's content starts at a depth of the tree.
export const rowStart = (depth = 0): number => ROW.pad + Math.min(depth, ROW.deepest) * ROW.indent;

type Props = Omit<PressableProps, "style" | "children"> & {
  depth?: number;
  // The one that is current, as the open page in the desktop's sidebar.
  selected?: boolean;
  // What it stands on, when that is not the page's surface.
  ground?: string;
  // Whether the space to the next row is the row's own. Not in a wrapper that has it.
  spaced?: boolean;
  // Layout only: the shape and its colours are the row's.
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
};

// A row to press. Opaque, because one that is held or swiped leaves the list's ground.
export function RowSurface({
  depth = 0,
  selected = false,
  ground,
  spaced = true,
  style,
  children,
  ...press
}: Props) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      {...press}
      style={({ pressed }) => [
        styles.row,
        spaced && styles.spaced,
        { paddingLeft: rowStart(depth) },
        style,
        {
          backgroundColor: pressed
            ? colors.rowPressed
            : selected
              ? colors.rowSelected
              : (ground ?? colors.surface),
        },
      ]}
    >
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: ROW.height,
    flexDirection: "row",
    alignItems: "center",
    gap: ROW.gap,
    paddingRight: ROW.pad,
    borderRadius: ROW.radius,
    borderCurve: "continuous",
  },
  spaced: { marginBottom: ROW.space },
});
