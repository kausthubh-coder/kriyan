import { ConvexReactClient } from "convex/react";

const url = process.env.EXPO_PUBLIC_CONVEX_URL;
if (!url) throw new Error("EXPO_PUBLIC_CONVEX_URL is missing. Run `bun run setup` to copy the dev env.");

/**
 * One client for the app. Actions outside components (undo, notifications) use it directly.
 * Unsent changes live only in this page, so on the web the browser asks before closing it on them.
 */
export const convex = new ConvexReactClient(url, { unsavedChangesWarning: true });

/** Whether a change made now has to wait. The socket can look open for a while after Wi-Fi drops. */
export function offline(): boolean {
  return !convex.connectionState().isWebSocketConnected || globalThis.navigator?.onLine === false;
}
