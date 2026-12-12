import type { Document } from "@lydie/contract";
import { useEffect, useRef, useState } from "react";
import { AppState, StyleSheet, TextInput } from "react-native";

import { renamePage, UNTITLED } from "@/core/pages";
import { useCore } from "@/core/react";
import { useTheme } from "@/theme";

const SAVE_DELAY_MS = 300;

type Props = { page: Document; autoFocus: boolean };

export function PageTitle({ page, autoFocus }: Props) {
  const core = useCore();
  const { colors } = useTheme();
  // The text while it is being edited; null: what the database says.
  const [draft, setDraft] = useState<string | null>(null);
  const unsaved = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { id } = page;

  const save = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const title = unsaved.current;
    unsaved.current = null;
    if (title === null) return Promise.resolve();
    return renamePage(core, id, title).catch((error: unknown) =>
      console.error("Renaming failed", error),
    );
  };
  const latestSave = useRef(save);
  useEffect(() => {
    latestSave.current = save;
  });

  // Leaving the page or the app must not lose the last letters.
  useEffect(() => {
    const background = AppState.addEventListener("change", (state) => {
      if (state !== "active") void latestSave.current();
    });
    return () => {
      background.remove();
      void latestSave.current();
    };
  }, []);

  return (
    <TextInput
      accessibilityLabel="Title"
      autoFocus={autoFocus}
      multiline
      scrollEnabled={false}
      submitBehavior="blurAndSubmit"
      returnKeyType="done"
      maxLength={255}
      placeholder={UNTITLED}
      placeholderTextColor={colors.tertiary}
      selectionColor={colors.text}
      style={[styles.title, { color: colors.text }]}
      value={draft ?? (page.title === UNTITLED ? "" : page.title)}
      onChangeText={(text) => {
        // A pasted line break would otherwise end up in the title.
        const title = text.replace(/\s*\n\s*/g, " ");
        setDraft(title);
        unsaved.current = title;
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => void latestSave.current(), SAVE_DELAY_MS);
      }}
      onBlur={() => void save().then(() => setDraft(null))}
    />
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 30, lineHeight: 37, fontWeight: "700", letterSpacing: -0.4, padding: 0 },
});
