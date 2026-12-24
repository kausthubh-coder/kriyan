// Names Clerk's script in the built index.html, so the browser fetches it beside ours instead of
// after ours has run. The host comes from the publishable key, which is why it isn't in public/.
//   node apps/app/scripts/preload-clerk.mjs <dist> <publishable key>

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// The builder Clerk's own loader uses: a preload of any other address would be a second download.
import { clerkJSScriptUrl } from "@clerk/shared/loadClerkJsScript";

export function preloadClerk(dist, publishableKey) {
  const script = clerkJSScriptUrl({ publishableKey });
  const file = join(dist, "index.html");
  const html = readFileSync(file, "utf8");
  if (html.includes(script)) return script;
  const tags = [
    // Clerk's "who is signed in" calls carry cookies, so they use a second connection.
    `<link rel="preconnect" href="${new URL(script).origin}" crossorigin="use-credentials" />`,
    `<link rel="preload" href="${script}" as="script" crossorigin="anonymous" />`,
  ];
  if (!html.includes("</head>")) throw new Error(`${file} has no </head>.`);
  writeFileSync(file, html.replace("</head>", `${tags.join("")}</head>`));
  return script;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dist, key] = process.argv.slice(2);
  console.log(preloadClerk(dist, key));
}
