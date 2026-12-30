// Focuses a field that has just come on screen. The selection toolbar's button that opened it still has
// focus as it goes away, which leaves focus on the page: take it again a moment later, unless the person
// has pressed somewhere since.
export function takeFocus(field: HTMLElement): () => void {
  const focus = () => {
    const current = document.activeElement;
    if (current === field) return;
    // Nowhere, or still the editor or its toolbar, where the press came from.
    if (!current || current === document.body || current.closest("[data-lydie-editor]"))
      field.focus({ preventScroll: true });
  };
  field.focus({ preventScroll: true });
  const frame = requestAnimationFrame(focus);
  const timers = [50, 200].map((ms) => setTimeout(focus, ms));
  const stop = () => {
    cancelAnimationFrame(frame);
    for (const timer of timers) clearTimeout(timer);
    document.removeEventListener("pointerdown", stop, true);
  };
  document.addEventListener("pointerdown", stop, true);
  return stop;
}
