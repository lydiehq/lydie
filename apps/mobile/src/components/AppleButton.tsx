import {
  AppleAuthenticationButton,
  AppleAuthenticationButtonStyle,
  AppleAuthenticationButtonType,
} from "expo-apple-authentication";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { useTheme } from "@/theme";

type Props = { pending: boolean; disabled: boolean; onPress: () => void };

// Apple's own button, as its guidelines ask; it has no disabled state. iOS only.
export function AppleButton({ pending, disabled, onPress }: Props) {
  const { dark, colors } = useTheme();
  const off = pending || disabled;
  return (
    <View
      pointerEvents={off ? "none" : "auto"}
      accessibilityElementsHidden={off}
      style={off && styles.dimmed}
    >
      <AppleAuthenticationButton
        buttonType={AppleAuthenticationButtonType.CONTINUE}
        buttonStyle={
          dark ? AppleAuthenticationButtonStyle.WHITE : AppleAuthenticationButtonStyle.BLACK
        }
        cornerRadius={10}
        style={styles.button}
        onPress={onPress}
      />
      {pending ? <ActivityIndicator color={colors.surface} style={styles.spinner} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  button: { height: 48, width: "100%" },
  dimmed: { opacity: 0.6 },
  spinner: { position: "absolute", right: 16, top: 0, bottom: 0 },
});
