// "Today" and "now" in the person's own time zone, never the server's UTC date.

import { useEffect, useState } from "react";
import { AppState, Platform } from "react-native";
import { todayIn, zonedParts, type CivilDate } from "@kriyan/core/dates";

export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export interface Clock {
  timeZone: string;
  today: CivilDate;
  /** Minutes after midnight. */
  now: number;
}

function read(): Clock {
  const timeZone = deviceTimeZone();
  const at = Date.now();
  return { timeZone, today: todayIn(timeZone, at), now: zonedParts(at, timeZone).minutes };
}

/**
 * Runs when the person comes back: the tab or window gets focus, or the app comes to the front.
 * Returns what stops it.
 */
export function onReturn(run: () => void): () => void {
  const state = AppState.addEventListener("change", (next) => {
    if (next === "active") run();
  });
  // A window behind another one stays "active" on the web; only focus says it's in use again.
  if (Platform.OS === "web") window.addEventListener("focus", run);
  return () => {
    state.remove();
    if (Platform.OS === "web") window.removeEventListener("focus", run);
  };
}

/**
 * Ticks every 30 seconds so the now line and "today" roll over on their own, and on coming back,
 * because a sleeping laptop's timers stop.
 */
export function useClock(): Clock {
  const [clock, setClock] = useState(read);
  useEffect(() => {
    const tick = () => {
      const next = read();
      setClock((prev) => (prev.today === next.today && prev.now === next.now ? prev : next));
    };
    const id = setInterval(tick, 30_000);
    const stop = onReturn(tick);
    return () => {
      clearInterval(id);
      stop();
    };
  }, []);
  return clock;
}
