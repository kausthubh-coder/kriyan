// Saves what's being typed when its editor goes away: closed, left with Back, or the page itself
// reloaded, closed or put in the background.

import { useEffect, useRef } from "react";
import { AppState, Platform } from "react-native";

/** `save` answers whether there was anything left to save. */
export function useSaveOnLeave(save: () => boolean) {
  const latest = useRef(save);
  useEffect(() => {
    latest.current = save;
  });
  useEffect(() => {
    const run = () => latest.current();
    if (Platform.OS === "web") {
      // A change sent as the page goes away mostly dies with it, so the browser asks first. By the
      // time the person has answered, it's saved.
      const leaving = (e: BeforeUnloadEvent) => {
        if (run()) e.preventDefault();
      };
      const hidden = () => {
        if (document.visibilityState === "hidden") run();
      };
      window.addEventListener("beforeunload", leaving);
      document.addEventListener("visibilitychange", hidden);
      return () => {
        window.removeEventListener("beforeunload", leaving);
        document.removeEventListener("visibilitychange", hidden);
        run();
      };
    }
    // Android may stop an app in the background without another word.
    const state = AppState.addEventListener("change", (next) => {
      if (next === "background") run();
    });
    return () => {
      state.remove();
      run();
    };
  }, []);
}
