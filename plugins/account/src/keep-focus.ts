// A button that ends something goes with its row, and the keyboard's place with it: the settings
// window then puts the focus at its own start. Called with the button before that; what it returns,
// once the row may be gone, moves to the button that took its place in the section, or to the section
// when none is left. Not when the person has gone on by themselves.
export function keepFocus(button: Element): () => void {
  const section = button.closest("section");
  const index = section ? [...section.querySelectorAll("button")].indexOf(button as never) : -1;
  const wentOn = new AbortController();
  const events = { signal: wentOn.signal, capture: true };
  document.addEventListener("keydown", () => wentOn.abort(), events);
  document.addEventListener("pointerdown", () => wentOn.abort(), events);
  const move = () => {
    if (!section || button.isConnected || wentOn.signal.aborted) return;
    wentOn.abort();
    const buttons = section.querySelectorAll("button");
    const next = buttons[Math.min(index, buttons.length - 1)];
    if (next) return next.focus();
    section.tabIndex = -1;
    section.style.outline = "none";
    section.focus();
  };
  // The question that was asked gives the focus back a frame after it has left.
  const settle = () =>
    document.querySelector("[role=alertdialog]")
      ? requestAnimationFrame(settle)
      : requestAnimationFrame(() => requestAnimationFrame(move));
  return settle;
}
