import type { Collab } from "@lydie/sync";

// The browser asks before the tab goes while text is only in it: not stored on this device, and not
// with the server. Only a browser: Electron would keep its window open without a word.
export function askBeforeLosingText({ status }: Pick<Collab, "status">): () => void {
  const ask = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    // Safari, and Chrome before 119.
    event.returnValue = true;
  };
  // Listened for only then: a page that always listens is not kept for the back button.
  const look = () => {
    const isUnsafe = Object.values(status.get().documents).some((doc) => doc.isUnsafe);
    if (isUnsafe) addEventListener("beforeunload", ask);
    else removeEventListener("beforeunload", ask);
  };
  const off = status.subscribe(look);
  look();
  return () => {
    off();
    removeEventListener("beforeunload", ask);
  };
}
