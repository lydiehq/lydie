import { Pressable, StyleSheet, Switch, Text, View } from "react-native";

import type { TYPE_SYMBOLS } from "@/components/collection/symbols";
import { Icon } from "@/components/Icon";
import { ROW } from "@/components/RowSurface";
import { useTheme } from "@/theme";

type Props = {
  label: string;
  icon?: (typeof TYPE_SYMBOLS)["text"];
  shown: boolean;
  // Each left out where it cannot be done.
  onShow?: (shown: boolean) => void;
  onUp?: () => void;
  onDown?: () => void;
};

// Something that shows or not, at a place among others.
export function ArrangeRow({ label, icon, shown, onShow, onUp, onDown }: Props) {
  const { colors } = useTheme();
  return (
    <View style={styles.row}>
      {icon ? <Icon name={icon} size={18} color={colors.secondary} /> : null}
      <Text
        numberOfLines={1}
        style={[
          styles.label,
          icon && styles.beside,
          { color: shown ? colors.text : colors.secondary },
        ]}
      >
        {label}
      </Text>
      <Move label={`Move ${label} up`} up onPress={onUp} />
      <Move label={`Move ${label} down`} onPress={onDown} />
      <Switch
        accessibilityLabel={`Show ${label}`}
        value={shown}
        disabled={!onShow}
        onValueChange={onShow}
      />
    </View>
  );
}

type MoveProps = { label: string; up?: boolean; onPress?: () => void };

function Move({ label, up = false, onPress }: MoveProps) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !onPress }}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => [
        styles.move,
        !onPress && styles.off,
        pressed && { backgroundColor: colors.rowPressed },
      ]}
    >
      <Icon
        name={
          up
            ? { ios: "chevron.up", android: "keyboard_arrow_up" }
            : { ios: "chevron.down", android: "keyboard_arrow_down" }
        }
        size={14}
        weight="medium"
        color={colors.secondary}
        most={1.6}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: ROW.inset + ROW.pad,
    paddingRight: ROW.inset + ROW.pad,
  },
  label: { flex: 1, fontSize: 17 },
  beside: { marginLeft: 12 },
  move: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: ROW.radius,
  },
  off: { opacity: 0.25 },
});
