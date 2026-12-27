import type { Document } from "@lydie/contract";
import { use, useEffect, useRef, useState } from "react";
import { AppState, StyleSheet, TextInput } from "react-native";

import { FocusText } from "@/components/focus-text";
import { renamePage, UNTITLED } from "@/core/pages";
import { useCore } from "@/core/react";
import { useTheme } from "@/theme";

const SAVE_DELAY_MS = 300;

type Props = { page: Document; autoFocus: boolean };

export function PageTitle({ page, autoFocus }: Props) {
  const core = useCore();
  const { colors } = useTheme();
  const focusText = use(FocusText);
  // The text while it is being edited; null: what the database says.
  const [draft, setDraft] = useState<string | null>(null);
  const unsaved = useRef<string | null>(null);
  // Saved on blur: the draft stays until the database's title changes, so the old one never flashes.
  const settling = useRef(false);
  const edits = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { id } = page;

  const save = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const title = unsaved.current;
    unsaved.current = null;
    if (title === null) return Promise.resolve(true);
    return renamePage(core, id, title).then(
      () => true,
      (error: unknown) => {
        console.error("Renaming failed", error);
        return false;
      },
    );
  };
  const shownTitle = page.title === UNTITLED ? "" : page.title;
  const latestSave = useRef(save);
  const latest = useRef({ draft, shownTitle });
  useEffect(() => {
    latestSave.current = save;
    latest.current = { draft, shownTitle };
  });

  useEffect(() => {
    if (!settling.current) return;
    settling.current = false;
    setDraft(null);
  }, [page.title]);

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
      // Large already: at the largest sizes long words would break in the middle.
      maxFontSizeMultiplier={1.6}
      multiline
      scrollEnabled={false}
      submitBehavior="blurAndSubmit"
      returnKeyType="done"
      maxLength={255}
      placeholder={UNTITLED}
      placeholderTextColor={colors.tertiary}
      selectionColor={colors.text}
      style={[styles.title, { color: colors.text }]}
      value={draft ?? shownTitle}
      onChangeText={(text) => {
        // A pasted line break would otherwise end up in the title.
        const title = text.replace(/\s*\n\s*/g, " ");
        settling.current = false;
        edits.current++;
        setDraft(title);
        unsaved.current = title;
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => void latestSave.current(), SAVE_DELAY_MS);
      }}
      // Return ends the title and goes on in the text, as in the web app.
      onSubmitEditing={() => focusText?.()}
      onBlur={() => {
        const edit = edits.current;
        void save().then((saved) => {
          // Typed again since: that edit has its own save.
          if (edits.current !== edit) return;
          const now = latest.current;
          const caughtUp = now.draft === null || now.draft.trim().slice(0, 255) === now.shownTitle;
          if (!saved || caughtUp) setDraft(null);
          else settling.current = true;
        });
      }}
    />
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 30, lineHeight: 37, fontWeight: "700", letterSpacing: -0.4, padding: 0 },
});
