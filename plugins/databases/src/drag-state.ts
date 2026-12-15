import { useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

// What a drag shows on a target (a drop line, a highlight), cleared once the drag is over
// wherever it ended: a drag cancelled with Escape over the target sends it no dragleave it can
// tell from moving between its children, and a drop elsewhere sends it nothing.
export function useDragState<T>(): [T | null, Dispatch<SetStateAction<T | null>>] {
  const [value, setValue] = useState<T | null>(null);
  const active = value !== null;
  useEffect(() => {
    if (!active) return;
    const end = () => setValue(null);
    window.addEventListener("drop", end, true);
    window.addEventListener("dragend", end, true);
    return () => {
      window.removeEventListener("drop", end, true);
      window.removeEventListener("dragend", end, true);
    };
  }, [active]);
  return [value, setValue];
}
