// The app in a box on a page that is not its own: what keeps the two from disturbing each other.
// The app was written to have the document to itself, so its stylesheet is global, its menus and
// dialogs go to the body, and its shortcuts listen on the window.
import { APP_ROOT, PAGE_PART } from "./embed-marks.ts";

// The scoped stylesheet (`scope-css.ts`) needs `@scope`: Chrome 118, Safari 17.4, Firefox 146. A
// page should offer the app's own host instead where this is false.
export function canEmbed(): boolean {
  return "CSSScopeRule" in globalThis;
}

// Says which parts of the document are the page's and which the app's. Before the app's stylesheet
// loads: until then everything in the body would count as the app's.
export function markPage(element: HTMLElement): void {
  for (const child of document.body.children) child.setAttribute(PAGE_PART, "");
  element.setAttribute(APP_ROOT, "");
}

export function loadStylesheet(href: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    link.addEventListener("load", () => resolve());
    link.addEventListener("error", () => {
      link.remove();
      reject(new Error(`Could not load ${href}`));
    });
    document.head.append(link);
  });
}

// Whether something on the page belongs to the app: in its box, or in a menu, dialog or the like it
// put in the body.
export function isInApp(element: HTMLElement, target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return element.contains(target) || target.closest(`body > :not([${PAGE_PART}])`) !== null;
}

// The app hears keys, and the mouse's back and forward buttons, only while the person is in it:
// the last press or focus was inside. Elsewhere on the page ⌘K, Escape and the arrow keys do what
// they do on any page. Call before the app mounts, so this listens first. Returns the cleanup.
export function keepKeysInside(element: HTMLElement): () => void {
  let inside = isInApp(element, document.activeElement);
  const onEnter = (event: Event) => {
    inside = isInApp(element, event.target);
  };
  const onKey = (event: KeyboardEvent) => {
    // Focus falls to the body when what had it goes away (a closed menu): still where it was.
    const here = event.target === document.body ? inside : isInApp(element, event.target);
    // The browser still does its own thing with the key; only listeners are skipped.
    if (!here) event.stopImmediatePropagation();
  };
  const onMouseUp = (event: MouseEvent) => {
    if (event.button >= 3 && !isInApp(element, event.target)) event.stopImmediatePropagation();
  };
  const capture = { capture: true };
  // Both: after a native drag (a card moved on a board) WebKit skips the next `pointerdown`.
  const enters = ["pointerdown", "mousedown", "focusin"];
  for (const type of enters) window.addEventListener(type, onEnter, capture);
  window.addEventListener("keydown", onKey, capture);
  window.addEventListener("keyup", onKey, capture);
  window.addEventListener("mouseup", onMouseUp, capture);
  return () => {
    for (const type of enters) window.removeEventListener(type, onEnter, capture);
    window.removeEventListener("keydown", onKey, capture);
    window.removeEventListener("keyup", onKey, capture);
    window.removeEventListener("mouseup", onMouseUp, capture);
  };
}
