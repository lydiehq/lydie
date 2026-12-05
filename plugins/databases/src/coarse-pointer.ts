import { useSyncExternalStore } from "react";

// Touch screens have no hover: what the table mounts only under the pointer has to be there from
// the start. CSS can use Tailwind's `pointer-coarse:`; this is for what is mounted or not.
const query =
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(pointer: coarse)")
    : null;

function subscribe(onChange: () => void) {
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
}

export function useCoarsePointer(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => query?.matches ?? false,
    () => false,
  );
}
