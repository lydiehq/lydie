import { useEffect, useRef, useState } from "react";

import { GoogleIcon } from "../icons/GoogleIcon";
import { AppleButton } from "./AppleButton";
import { Button } from "./Button";

type Provider = "google" | "apple";

type Props = {
  // What the server offers; empty when it could not say.
  ask: () => Promise<readonly Provider[]>;
  // The server refused Apple when it was pressed, whatever it listed.
  refusesApple?: boolean;
  isDisabled?: boolean;
  onPress: (provider: Provider) => void;
};

const KEY = "lydie:offers-apple";

// Storage can be blocked: then every form asks anew.
function remembered(): boolean | null {
  try {
    const value = localStorage.getItem(KEY);
    return value === null ? null : value === "true";
  } catch {
    return null;
  }
}

function remember(offersApple: boolean) {
  try {
    localStorage.setItem(KEY, String(offersApple));
  } catch {}
}

// What is under Google's button. "room": the server has not answered, or it did after the person
// had begun, when nothing on the form may move any more.
type Below = "apple" | "room" | "nothing";

// Apple's button shows only when the server offers it: another would send the person away for
// nothing. An answer that comes after the person has begun changes the layout on the next visit.
export function ProviderButtons({ ask, refusesApple = false, isDisabled, onPress }: Props) {
  const [below, setBelow] = useState<Below>(() => {
    const known = remembered();
    return known === null ? "room" : known ? "apple" : "nothing";
  });
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const form = root.current?.closest("form");
    const answered = new AbortController();
    let hasBegun = false;
    // Not the focus itself: a form can put it on its first field when it opens.
    for (const event of ["pointerdown", "keydown", "input"]) {
      form?.addEventListener(event, () => (hasBegun = true), {
        capture: true,
        signal: answered.signal,
      });
    }
    const answer = (all: readonly Provider[]) => {
      const offered = all.length > 0 ? all.includes("apple") : remembered() === true;
      remember(offered);
      if (answered.signal.aborted) return;
      answered.abort();
      setBelow((was) => {
        if (was === "nothing" && hasBegun) return was;
        return offered ? "apple" : hasBegun ? "room" : "nothing";
      });
    };
    ask().then(answer, () => answer([]));
    return () => answered.abort();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- asked once for each form
  }, []);
  return (
    <div ref={root} className="flex flex-col gap-2">
      <Button
        variant="secondary"
        className="w-full gap-2"
        isDisabled={isDisabled}
        onPress={() => onPress("google")}
      >
        <GoogleIcon className="size-4 shrink-0" />
        Continue with Google
      </Button>
      {below === "apple" && !refusesApple ? (
        <AppleButton className="w-full" isDisabled={isDisabled} onPress={() => onPress("apple")} />
      ) : (
        below !== "nothing" && <div data-testid="apple-room" className="h-7.5" />
      )}
    </div>
  );
}
