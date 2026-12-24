// A ticked row stays where it was for a moment, ticked, before it moves to Done. The server
// answers sooner than that, so the lists keep showing what they had until the moment is over.

import { useState } from "react";
import { createStore } from "./store";

const HOLD_MS = 900;

/** How many ticks are in their moment now. */
const held = createStore(0);

/** Holds every list as it is for 0.9 s, or until `letGo`; `over` resolves when it ends. */
export function holdLists(): { letGo: () => void; over: Promise<void> } {
  held.set((n) => n + 1);
  let end: () => void = () => undefined;
  const over = new Promise<void>((resolve) => {
    end = resolve;
  });
  let done = false;
  const letGo = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    held.set((n) => n - 1);
    end();
  };
  const timer = setTimeout(letGo, HOLD_MS);
  return { letGo, over };
}

/** `live`, or what it was when the hold began. `key` is what it's an answer to: a new day never waits. */
export function useHeld<T>(live: T | undefined, key: string): T | undefined {
  const holding = held.useValue((n) => n > 0);
  const [last, setLast] = useState({ live, key });
  if (last.key !== key || (!holding && last.live !== live)) setLast({ live, key });
  return holding && last.key === key && last.live !== undefined ? last.live : live;
}
