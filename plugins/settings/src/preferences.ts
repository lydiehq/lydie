// Per-device preferences (this plugin's `app.storage`) and how the window applies them: the editor
// reads them from <html> (CSS variables, `data-editor-font`), not from storage.
// apps/web/public/theme.js reads the theme, reduced motion, the font size and the font before the
// app loads, under their stored names (`plugin:settings:appearance.*`, `plugin:settings:editor.*`).
import type { AppApi } from "@lydie/plugin-api";
import { REDUCE_MOTION_ATTRIBUTE } from "@lydie/plugin-api/ui";

export const PREFS = {
  theme: "appearance.theme",
  reduceMotion: "appearance.reduceMotion",
  fontSize: "editor.fontSize",
  font: "editor.font",
  lineWidth: "editor.lineWidth",
  spellcheck: "editor.spellcheck",
} as const;

export type Theme = "light" | "dark" | "system";
export type LineWidth = "narrow" | "default" | "wide" | "full";
export type EditorFont = "sans" | "serif" | "mono";

export const DEFAULTS = {
  // Light until the person picks dark or system (apps/web/public/theme.js mirrors it).
  theme: "light" as Theme,
  // Off follows the system, which can ask for less motion on its own.
  reduceMotion: false,
  fontSize: 16,
  font: "sans" as EditorFont,
  lineWidth: "default" as LineWidth,
  spellcheck: true,
};

export const FONT_SIZES = [13, 14, 15, 16, 17, 18, 20, 22, 24];

// `family` is the stack editor-content.css gives the document, for showing each choice in itself.
export const EDITOR_FONTS: Record<EditorFont, { label: string; family: string }> = {
  sans: { label: "Default", family: "var(--font-sans)" },
  serif: { label: "Serif", family: "var(--font-document-serif)" },
  mono: { label: "Mono", family: "var(--font-document-mono)" },
};

// `--page-text-width`, the text column of every page (null: the stylesheet's own, 43 of the
// document's rem: 688px at 16px). In `--doc-rem`, so the column grows with the text size.
export const LINE_WIDTHS: Record<LineWidth, { label: string; css: string | null }> = {
  narrow: { label: "Narrow", css: "calc(var(--doc-rem) * 33)" },
  default: { label: "Default", css: null },
  wide: { label: "Wide", css: "calc(var(--doc-rem) * 53)" },
  full: { label: "Full width", css: "100%" },
};

// Applies the theme, reduced motion, the editor's measurements, font and spellchecking to the
// window, now and whenever they change. Returns the cleanup.
export function applyPreferences(app: AppApi): () => void {
  if (typeof document === "undefined") return () => {};
  const root = document.documentElement;
  const media = window.matchMedia?.("(prefers-color-scheme: dark)") ?? null;
  const apply = () => {
    const theme = app.storage.get<Theme>(PREFS.theme) ?? DEFAULTS.theme;
    const dark = theme === "dark" || (theme === "system" && Boolean(media?.matches));
    root.classList.toggle("dark", dark);
    root.classList.toggle("system", theme === "system");
    root.dataset.theme = theme;
    app.setColorScheme(theme);
    root.toggleAttribute(
      REDUCE_MOTION_ATTRIBUTE,
      app.storage.get<boolean>(PREFS.reduceMotion) ?? DEFAULTS.reduceMotion,
    );
    const size = app.storage.get<number>(PREFS.fontSize) ?? DEFAULTS.fontSize;
    if (size === DEFAULTS.fontSize) root.style.removeProperty("--editor-font-size");
    else root.style.setProperty("--editor-font-size", `${size}px`);
    const font = app.storage.get<EditorFont>(PREFS.font) ?? DEFAULTS.font;
    if (font === "serif" || font === "mono") root.dataset.editorFont = font;
    else delete root.dataset.editorFont;
    const width = LINE_WIDTHS[app.storage.get<LineWidth>(PREFS.lineWidth) ?? DEFAULTS.lineWidth];
    if (width?.css) root.style.setProperty("--page-text-width", width.css);
    else root.style.removeProperty("--page-text-width");
    // Inherited by every editable element that does not set its own.
    root.spellcheck = app.storage.get<boolean>(PREFS.spellcheck) ?? DEFAULTS.spellcheck;
  };
  apply();
  const offs = Object.values(PREFS).map((key) => app.storage.subscribe?.(key, apply) ?? (() => {}));
  media?.addEventListener("change", apply);
  return () => {
    for (const off of offs) off();
    media?.removeEventListener("change", apply);
  };
}
