// What counts as a click. prosemirror-view 1.43 and later also calls `handleClick` at the end of a drag in a
// read-only page, and a browser sends `click` after any press and release on one element.

// How far the pointer may move between them, in CSS pixels.
const SLOP = 4;

type Pointer = Pick<MouseEvent, "clientX" | "clientY">;

const stayed = (press: Pointer | null, { clientX, clientY }: Pointer) =>
  !press || Math.hypot(clientX - press.clientX, clientY - press.clientY) <= SLOP;

let last: Pointer | null = null;
const watched = new WeakSet<Document>();

function watchPresses() {
  if (typeof document === "undefined" || watched.has(document)) return;
  watched.add(document);
  const press = ({ clientX, clientY }: MouseEvent) => void (last = { clientX, clientY });
  // A finger's `mousedown` comes after its release.
  document.addEventListener("pointerdown", press, true);
  document.addEventListener("mousedown", press, true);
}

// Wraps a `handleClick` or `handleClickOn` that opens something or acts: not called for a drag or a Shift-click,
// which select text. Those count as handled, or prosemirror-view would select the link they end on in place of
// the text. What was selected before the press does not matter: the browser lets go of it only on the release.
export function onTextClick<Args extends unknown[]>(
  handler: (...args: Args) => boolean | void,
): (...args: Args) => boolean | void {
  watchPresses();
  return (...args) => {
    const event = args.find((arg): arg is MouseEvent => arg instanceof MouseEvent);
    if (event && (event.shiftKey || !stayed(last, event))) return true;
    return handler(...args);
  };
}

// A button of a node view: the selection stays where it is, whatever it is, and a press that wandered off does
// nothing. Pressed by a key it has no place, and acts.
export function onButtonPress(button: HTMLElement, act: (event: MouseEvent) => void) {
  let press: MouseEvent | null = null;
  button.addEventListener("mousedown", (event) => {
    press = event;
    event.preventDefault();
  });
  button.addEventListener("click", (event) => {
    const isClick = event.detail === 0 || stayed(press, event);
    press = null;
    if (isClick) act(event);
  });
}
