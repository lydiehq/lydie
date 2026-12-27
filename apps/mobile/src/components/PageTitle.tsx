import type { PageHeadAction, PageHeadState } from "@lydie/contract/screens";
import { use, useEffect } from "react";
import { AppState, StyleSheet, TextInput } from "react-native";

import { FocusText } from "@/components/focus-text";
import { useTheme } from "@/theme";

type Props = {
  state: Pick<PageHeadState, "titleText" | "placeholder">;
  dispatch: (action: PageHeadAction) => void;
  autoFocus: boolean;
};

export function PageTitle({ state: { titleText, placeholder }, dispatch, autoFocus }: Props) {
  const { colors } = useTheme();
  const focusText = use(FocusText);

  // Leaving the app must not lose the last letters. Leaving the page, the screen sees to itself.
  useEffect(() => {
    const background = AppState.addEventListener("change", (state) => {
      if (state !== "active") dispatch({ type: "leaveTitle" });
    });
    return () => background.remove();
  }, [dispatch]);

  return (
    <TextInput
      accessibilityLabel="Title"
      autoFocus={autoFocus}
      // Large already: at the largest sizes long words would break in the middle.
      maxFontSizeMultiplier={1.6}
      multiline
      scrollEnabled={false}
      submitBehavior="blurAndSubmit"
      returnKeyType="done"
      maxLength={255}
      placeholder={placeholder}
      placeholderTextColor={colors.tertiary}
      selectionColor={colors.text}
      style={[styles.title, { color: colors.text }]}
      value={titleText}
      onChangeText={(text) => dispatch({ type: "typeTitle", text })}
      // Return ends the title and goes on in the text, as in the web app.
      onSubmitEditing={() => focusText?.()}
      onBlur={() => dispatch({ type: "leaveTitle" })}
    />
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 30, lineHeight: 37, fontWeight: "700", letterSpacing: -0.4, padding: 0 },
});
