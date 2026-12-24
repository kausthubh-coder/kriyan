// On the web, Inter is one family with four weights, so `font-weight` picks the face and
// the browser and the Critly check both read "Inter". The stylesheet with the tokens is
// injected here too, before the first frame.

import { useEffect, useState } from "react";
import { webCss } from "./tokens";

const WEIGHTS = [400, 500, 600, 700];
/** What a page in English, Spanish, French or German uses; index.html preloads these files. */
const LATIN =
  "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+2000-206F, U+20AC, U+2122, U+2190-2193, U+2212, U+2215, U+FEFF, U+FFFD";
/** Every other script Inter draws, fetched only when a title uses one. */
const REST =
  "U+0100-0130, U+0132-0151, U+0154-02BA, U+02BD-02C5, U+02C7-02D9, U+02DB, U+02DD-1FFF, U+2070-20AB, U+20AD-2121, U+2123-218F, U+2194-2211, U+2213-2214, U+2216-FEFE";

function inject() {
  if (typeof document === "undefined" || document.getElementById("kriyan-css")) return;
  const style = document.createElement("style");
  style.id = "kriyan-css";
  const face = (weight: number, file: string, range: string) =>
    `@font-face { font-family: "Inter"; font-style: normal; font-weight: ${weight}; font-display: block; src: url("/fonts/inter-${weight}-${file}.1.woff2") format("woff2"); unicode-range: ${range}; }`;
  const fontFaces = WEIGHTS.flatMap((w) => [face(w, "latin", LATIN), face(w, "rest", REST)]).join("\n");
  style.textContent = `${fontFaces}\n${webCss()}`;
  document.head.appendChild(style);
}

inject();

export function useAppFonts(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    // Wait for the faces (they are local, so this is quick); never longer than a second.
    const timeout = new Promise((resolve) => setTimeout(resolve, 1000));
    const load = Promise.all(WEIGHTS.map((w) => document.fonts.load(`${w} 16px Inter`)));
    void Promise.race([load, timeout]).finally(() => setReady(true));
  }, []);
  return ready;
}
