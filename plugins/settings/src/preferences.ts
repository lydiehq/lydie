// Per-device preferences (this plugin's `app.storage`) and how the window applies them: the editor
// reads them as CSS variables on <html>, not from storage. apps/web/public/theme.js reads the theme,
// reduced motion and the font size before the app loads, under their stored names
// (`plugin:settings:appearance.*`, `plugin:settings:editor.fontSize`).
import type { AppApi } from "@lydie/plugin-api";
import { REDUCE_MOTION_ATTRIBUTE } from "@lydie/plugin-api/ui";

export const PREFS = {
  theme: "appearance.theme",
  reduceMotion: "appearance.reduceMotion",
  fontSize: "editor.fontSize",
  lineWidth: "editor.lineWidth",
  spellcheck: "editor.spellcheck",
} as const;

export type Theme = "light" | "dark" | "system";
export type LineWidth = "narrow" | "default" | "wide" | "full";

export const DEFAULTS = {
  // Light until the person picks dark or system (apps/web/public/theme.js mirrors it).
  theme: "light" as Theme,
  // Off follows the system, which can ask for less motion on its own.
  reduceMotion: false,
  fontSize: 16,
  lineWidth: "default" as LineWidth,
  spellcheck: true,
};

export const FONT_SIZES = [13, 14, 15, 16, 17, 18, 20, 22, 24];

// `--page-text-width`, the text column of every page (null: the stylesheet's own, 43 of the
// document's rem: 688px at 16px). In `--doc-rem`, so the column grows with the text size.
export const LINE_WIDTHS: Record<LineWidth, { label: string; css: string | null }> = {
  narrow: { label: "Narrow", css: "calc(var(--doc-rem) * 33)" },
  default: { label: "Default", css: null },
  wide: { label: "Wide", css: "calc(var(--doc-rem) * 53)" },
  full: { label: "Full width", css: "100%" },
};

// Applies the theme, reduced motion, the editor's measurements and spellchecking to the window, now
// and whenever they change. Returns the cleanup.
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
