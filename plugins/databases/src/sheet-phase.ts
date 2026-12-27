// Where the page panel is in its life (`PageSheet.tsx`). `closing` slides it out and becomes
// `closed`, when the host drops it; another "Open" before then keeps it.
export type SheetPhase = "open" | "expanding" | "closing" | "closed";

export type SheetEvent =
  | { type: "close"; animate: boolean }
  | { type: "closed" }
  | { type: "reopen" }
  | { type: "expand" }
  | { type: "expandFailed" };

export function sheetPhase(phase: SheetPhase, event: SheetEvent): SheetPhase {
  switch (event.type) {
    case "close":
      if (phase !== "open") return phase;
      return event.animate ? "closing" : "closed";
    case "closed":
      return phase === "closing" ? "closed" : phase;
    case "reopen":
      return phase === "closing" || phase === "closed" ? "open" : phase;
    case "expand":
      return phase === "open" ? "expanding" : phase;
    case "expandFailed":
      return phase === "expanding" ? "open" : phase;
  }
}
