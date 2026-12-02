import { useSyncExternalStore } from "react";

// Set on <html> when the person asked the app itself for less motion (the settings plugin, and
// apps/web/public/theme.js before the first paint). `styles/index.css` reads it too.
export const REDUCE_MOTION_ATTRIBUTE = "data-reduce-motion";

const QUERY = "(prefers-reduced-motion: reduce)";

// Whether to leave out motion: the system asks for it, or the person does in the app. For motion
// driven from JavaScript; CSS has the `motion-reduce:` and `motion-safe:` variants. Use this, never
// the media query on its own or the hook of `motion/react`, which only know the system's setting.
export function prefersReducedMotion(): boolean {
  if (typeof document === "undefined") return false;
  return (
    document.documentElement.hasAttribute(REDUCE_MOTION_ATTRIBUTE) ||
    (typeof matchMedia === "function" && matchMedia(QUERY).matches)
  );
}

function subscribe(onChange: () => void): () => void {
  const media = typeof matchMedia === "function" ? matchMedia(QUERY) : null;
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributeFilter: [REDUCE_MOTION_ATTRIBUTE] });
  media?.addEventListener("change", onChange);
  return () => {
    observer.disconnect();
    media?.removeEventListener("change", onChange);
  };
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, prefersReducedMotion, () => false);
}

// The `behavior` of a scroll that glides unless motion is reduced.
export function smoothScroll(): ScrollBehavior {
  return prefersReducedMotion() ? "auto" : "smooth";
}
