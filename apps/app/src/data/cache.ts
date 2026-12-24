// What the first screen showed last time, kept in this browser so opening the app draws your day
// at once and Clerk and Convex catch up behind it. It belongs to one signed-in person: another
// account, or signing out, empties it. Web only: the phone app's store holds a few small strings.

import { Platform } from "react-native";
import { readLocal, writeLocal } from "@/features/feel/storage";

const KEY = "kriyan.last-day.v1";
const MAX_CHARS = 400_000;
const MAX_AGE_MS = 3 * 86_400_000;

interface Saved {
  userId: string;
  at: number;
  answers: Record<string, unknown>;
}

function load(): Saved | null {
  if (Platform.OS !== "web" || typeof document === "undefined") return null;
  // Clerk sets this cookie to 0 when the session ends, in any tab, so a signed-out browser never
  // draws the day of whoever was here before.
  if (!/(?:^|; )__client_uat(?:_\w+)?=[1-9]/.test(document.cookie)) return null;
  try {
    const saved = JSON.parse(readLocal(KEY) ?? "null") as Saved | null;
    return saved && Date.now() - saved.at < MAX_AGE_MS ? saved : null;
  } catch {
    return null;
  }
}

const saved = load();
let owner = saved?.userId ?? null;
const answers = new Map<string, unknown>(Object.entries(saved?.answers ?? {}));
let claimed = false;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Someone was signed in here last time, and still is as far as this browser knows. */
export function hasSavedDay(): boolean {
  return answers.size > 0;
}

/**
 * Clerk has answered. Another person (or nobody): forget the answers. If changes were made on the
 * old person's day meanwhile, they wait for a token in the Convex client; reloading drops them.
 */
export function claimSavedDay(userId: string | null) {
  const wrong = !claimed && owner !== null && userId !== owner;
  claimed = true;
  if (userId === owner) return;
  answers.clear();
  writeLocal(KEY, null);
  owner = userId;
  if (wrong && Platform.OS === "web") window.location.reload();
}

export function recall(key: string): unknown {
  return answers.get(key);
}

export function remember(key: string, value: unknown) {
  if (Platform.OS !== "web" || owner === null) return;
  // Newest last, so the save keeps the answers this visit used.
  answers.delete(key);
  answers.set(key, value);
  clearTimeout(timer);
  timer = setTimeout(save, 1000);
}

function save() {
  if (owner === null) return;
  const text = JSON.stringify({
    userId: owner,
    at: Date.now(),
    answers: Object.fromEntries([...answers].slice(-12)),
  } satisfies Saved);
  if (text.length < MAX_CHARS) writeLocal(KEY, text);
}
