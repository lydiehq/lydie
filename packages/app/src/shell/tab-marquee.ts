import { prefersReducedMotion } from "@lydie/ui";

// A tab too narrow for its title: resting the pointer on it runs the title through, as a marquee,
// to its end, and it goes back when the pointer leaves. The title is whatever in the label is
// cut short (the shell's own title or a plugin's `tabTitle`), moved by its text indent, so
// nothing about how it is laid out changes.
export const MARQUEE_DELAY_MS = 1000;
const SPEED = 45; // px per second
const BACK_MS = 220;
// The mask's fade (16 px) and a little air, so the last letter comes clear of it.
const CLEAR = 22;
// What has run past the title's left edge fades out there, as its end does at the right.
const LEFT_FADE = "linear-gradient(to right, transparent, black 10px)";

type Running = { timer: ReturnType<typeof setTimeout> | undefined; back: () => void };
const running = new WeakMap<HTMLElement, Running>();

// The innermost element whose text is cut short.
export function cutShort(label: HTMLElement): HTMLElement | null {
  const cut = [...label.querySelectorAll<HTMLElement>("*")].filter(
    (el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== "visible",
  );
  return cut.find((el) => !cut.some((other) => other !== el && el.contains(other))) ?? null;
}

export function marqueeDistance(scrollWidth: number, clientWidth: number, fadeEnd: number) {
  return Math.max(0, scrollWidth - clientWidth + fadeEnd + CLEAR);
}

export function enterTab(tab: HTMLElement) {
  leaveTab(tab);
  if (prefersReducedMotion()) return;
  const state: Running = { timer: undefined, back: () => {} };
  state.timer = setTimeout(() => {
    const label = tab.querySelector<HTMLElement>("[data-tab-label]");
    const title = label && cutShort(label);
    if (!label || !title || typeof title.animate !== "function") return;
    const fadeEnd = parseFloat(getComputedStyle(label).getPropertyValue("--tab-fade-end")) || 0;
    const distance = marqueeDistance(title.scrollWidth, title.clientWidth, fadeEnd);
    title.style.maskImage = LEFT_FADE;
    const out = title.animate([{ textIndent: "0px" }, { textIndent: `${-distance}px` }], {
      duration: (distance / SPEED) * 1000,
      easing: "linear",
      fill: "forwards",
    });
    state.back = () => {
      const from = getComputedStyle(title).textIndent;
      out.cancel();
      const home = title.animate([{ textIndent: from }, { textIndent: "0px" }], {
        duration: BACK_MS,
        easing: "ease-out",
      });
      const clear = () => (title.style.maskImage = "");
      home.finished.then(clear, clear);
    };
  }, MARQUEE_DELAY_MS);
  running.set(tab, state);
}

export function leaveTab(tab: HTMLElement) {
  const state = running.get(tab);
  if (!state) return;
  clearTimeout(state.timer);
  state.back();
  running.delete(tab);
}
