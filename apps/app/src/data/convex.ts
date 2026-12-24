import { Platform } from "react-native";
import { ConvexReactClient } from "convex/react";

const url = process.env.EXPO_PUBLIC_CONVEX_URL;
if (!url) throw new Error("EXPO_PUBLIC_CONVEX_URL is missing. Run `bun run setup` to copy the dev env.");

/**
 * One client for the app. Actions outside components (undo, notifications) use it directly.
 * Every function needs a signed-in person, so queries wait for the first token and leave with it.
 */
export const convex = new ConvexReactClient(url, { unsavedChangesWarning: false, expectAuth: true });
// Connects now, while Clerk loads, instead of after it: the socket is up when the token arrives.
if (Platform.OS === "web" && typeof window !== "undefined") convex.connectionState();
