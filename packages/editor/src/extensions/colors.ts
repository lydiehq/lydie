import { COLORS, isColor } from "@lydie/markdown/colors";
import type { Color } from "@lydie/markdown/colors";
import { Extension, Mark } from "@tiptap/core";
import { Highlight as BaseHighlight } from "@tiptap/extension-highlight";

export { COLORS, isColor };
export type { Color };

// Text colour or highlight, as Notion's colour menu groups them.
export type ColorKind = "text" | "background";
// `color: null` is the default: no text colour, no highlight.
export type ColorChoice = { kind: ColorKind; color: Color | null };

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    textColor: {
      setTextColor: (color: Color) => ReturnType;
      unsetTextColor: () => ReturnType;
    };
    colors: {
      // Sets (or with `color: null` removes) a text colour or highlight and remembers it as the
      // last used colour.
      applyColor: (choice: ColorChoice) => ReturnType;
      // Notion's Mod-Shift-H: the last used colour, removed again where the whole selection has
      // it; the plain highlight while no colour was used yet.
      applyLastColor: () => ReturnType;
    };
  }
}

// Notion's HTML export: `highlight-red` is a text colour, `highlight-red_background` a highlight.
function notionClass(el: HTMLElement, kind: ColorKind): Color | null {
  for (const name of Array.from(el.classList)) {
    const match = /^highlight-([a-z]+?)(_background)?$/.exec(name);
    if (match && isColor(match[1]) && Boolean(match[2]) === (kind === "background"))
      return match[1];
  }
  return null;
}

// A CSS colour value that names one of ours. Other colours have no Markdown form.
function cssColor(value: string): Color | null {
  const name = value.trim().toLowerCase();
  return isColor(name) ? name : null;
}

export function textColorOf(el: HTMLElement): Color | null {
  const data = el.getAttribute("data-text-color");
  if (isColor(data)) return data;
  const font = el.tagName === "FONT" ? cssColor(el.getAttribute("color") ?? "") : null;
  return font ?? notionClass(el, "text") ?? cssColor(el.style.color);
}

export function highlightColorOf(el: HTMLElement): Color | null {
  const data = el.getAttribute("data-color");
  if (isColor(data)) return data;
  return notionClass(el, "background") ?? cssColor(el.style.backgroundColor);
}

// The `highlight` mark with a `color` (null: the plain `==x==`). Rendered as `data-color` only;
// editor-content.css draws the colours, so no inline style reaches a copy or the file.
export const Highlight = BaseHighlight.extend({
  addAttributes() {
    return {
      color: {
        default: null,
        // Yellow is the plain highlight here, as the menu sets it.
        parseHTML: (el) => {
          const color = highlightColorOf(el);
          return color === "yellow" ? null : color;
        },
        renderHTML: (attrs) => (isColor(attrs.color) ? { "data-color": attrs.color } : {}),
      },
    };
  },
  parseHTML() {
    return [
      // A Notion text colour is a <mark> too.
      { tag: "mark", getAttrs: (el) => (notionClass(el, "text") ? false : null) },
      { tag: "span", getAttrs: (el) => (highlightColorOf(el) ? null : false) },
    ];
  },
  addKeyboardShortcuts() {
    return { "Mod-Shift-h": () => this.editor.commands.applyLastColor() };
  },
});

export const TextColor = Mark.create({
  name: "textColor",
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (el) => textColorOf(el),
        renderHTML: (attrs) => (isColor(attrs.color) ? { "data-text-color": attrs.color } : {}),
      },
    };
  },
  parseHTML() {
    const ifColoured = (el: HTMLElement) => (textColorOf(el) ? null : false);
    return [
      { tag: "span", getAttrs: ifColoured },
      { tag: "mark", getAttrs: (el) => (notionClass(el, "text") ? null : false) },
      { tag: "font", getAttrs: ifColoured },
    ];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", HTMLAttributes, 0];
  },
  addCommands() {
    return {
      setTextColor:
        (color) =>
        ({ commands }) =>
          commands.setMark(this.name, { color }),
      unsetTextColor:
        () =>
        ({ commands }) =>
          commands.unsetMark(this.name),
    };
  },
});

const STORAGE_KEY = "lydie:last-color";
let lastColor: ColorChoice | null | undefined;

// The colour Mod-Shift-H applies, shared by every editor in the window and kept across reloads
// where localStorage exists.
export function getLastColor(): ColorChoice | null {
  if (lastColor === undefined) {
    lastColor = null;
    try {
      const stored = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? "null") as unknown;
      const choice = stored as Partial<ColorChoice> | null;
      if ((choice?.kind === "text" || choice?.kind === "background") && isColor(choice.color)) {
        lastColor = { kind: choice.kind, color: choice.color };
      }
    } catch {
      // Unreadable or unavailable storage: no last colour.
    }
  }
  return lastColor;
}

export function setLastColor(choice: ColorChoice | null) {
  lastColor = choice;
  try {
    if (choice) globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(choice));
    else globalThis.localStorage?.removeItem(STORAGE_KEY);
  } catch {
    // Storage full or blocked: remembered for this window only.
  }
}

// Lydie's yellow highlight is the plain one (SPEC.md, "Colours"), so `==x==` stays `==x==`.
function highlightAttrs(color: Color) {
  return { color: color === "yellow" ? null : color };
}

export function isColorActive(
  editor: { isActive: (name: string, attrs?: Record<string, unknown>) => boolean },
  { kind, color }: ColorChoice,
): boolean {
  if (kind === "text") {
    return color ? editor.isActive("textColor", { color }) : !editor.isActive("textColor");
  }
  if (!color) return !editor.isActive("highlight");
  if (color === "yellow") {
    return editor.isActive("highlight", { color: null }) || editor.isActive("highlight", { color });
  }
  return editor.isActive("highlight", { color });
}

export const Colors = Extension.create({
  name: "colors",
  addCommands() {
    return {
      applyColor:
        ({ kind, color }) =>
        ({ commands }) => {
          if (color) setLastColor({ kind, color });
          if (kind === "text") {
            return color ? commands.setTextColor(color) : commands.unsetTextColor();
          }
          return color
            ? commands.setMark("highlight", highlightAttrs(color))
            : commands.unsetHighlight();
        },
      applyLastColor:
        () =>
        ({ commands, editor }) => {
          const last = getLastColor();
          if (!last?.color) return commands.toggleHighlight();
          if (isColorActive(editor, last)) {
            return last.kind === "text" ? commands.unsetTextColor() : commands.unsetHighlight();
          }
          return commands.applyColor(last);
        },
    };
  },
});
