import { Platform, StyleSheet, View } from "react-native";

// Over the left edge of something that scrolls sideways: a finger that comes in from the edge of the
// screen then never reaches it, and goes back a page as everywhere else.
export function BackEdge() {
  return Platform.OS === "ios" ? (
    <View collapsable={false} accessibilityElementsHidden style={styles.edge} />
  ) : null;
}

const styles = StyleSheet.create({
  edge: { position: "absolute", top: 0, bottom: 0, left: 0, width: 20, zIndex: 2 },
});
