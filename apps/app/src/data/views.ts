// The screens' queries. Each starts once Clerk says someone is signed in; the client holds it
// until it has the token (data/convex.ts), so the two reach Convex together and no query runs
// signed out. `undefined` means loading.

import { useAuth } from "@clerk/expo";
import { useEffect } from "react";
import { useQuery } from "convex/react";
import { getFunctionName, type FunctionReference, type FunctionReturnType } from "convex/server";
import { api } from "@kriyan/convex/api";
import type { Id } from "@kriyan/convex/dataModel";
import { recall, remember } from "./cache";
import { convex } from "./convex";
import { useClock } from "./time";

export type TodayView = FunctionReturnType<typeof api.views.today>;
export type WeekView = FunctionReturnType<typeof api.views.week>;
export type SpaceView = FunctionReturnType<typeof api.views.space>;
export type DueView = FunctionReturnType<typeof api.views.due>;
export type ProgressView = FunctionReturnType<typeof api.views.progress>;
export type SpaceNode = FunctionReturnType<typeof api.views.spaces>[number];
export type TaskDoc = NonNullable<FunctionReturnType<typeof api.views.task>>;
export type TaskView = TodayView["anytime"][number];
export type Profile = FunctionReturnType<typeof api.account.profile>;
export type AskView = FunctionReturnType<typeof api.assistant.asks>[number];
export type ActionView = FunctionReturnType<typeof api.assistant.activity>[number];

export function useAuthed(): boolean {
  return useAuth().isSignedIn === true;
}

type Query = FunctionReference<"query">;

/** A screen you leave stays live this long, so coming back (or a day back) draws at once. */
const LINGER_MS = 5 * 60_000;

/**
 * Outside the hook on purpose: Convex tells listeners apart by identity, and the React compiler
 * turns an inline `() => undefined` into one shared function, so a second hold would undo the first.
 */
function hold(query: Query, args: Record<string, unknown>): () => void {
  return convex.watchQuery(query, args).onUpdate(() => undefined);
}

/**
 * A query that stays subscribed for a while after its screen is gone. With `keep`, its last
 * answer is also saved in this browser and shown until the live one arrives.
 */
export function useLive<Q extends Query>(query: Q, args: Q["_args"], keep = false): Q["_returnType"] | undefined {
  const authed = useAuthed();
  const live = useQuery(query, ...([authed ? args : "skip"] as never)) as Q["_returnType"] | undefined;
  const text = JSON.stringify(args);
  const key = `${getFunctionName(query)} ${text}`;
  useEffect(() => {
    if (keep && live !== undefined) remember(key, live);
  }, [keep, key, live]);
  useEffect(() => {
    if (!authed) return;
    const stop = hold(query, JSON.parse(text));
    return () => void setTimeout(stop, LINGER_MS);
  }, [authed, query, text]);
  return live ?? (keep ? (recall(key) as Q["_returnType"] | undefined) : undefined);
}

/** Loads a day before it's asked for, and saves it: tomorrow's is what opens the app in the morning. */
export function prefetchDay(date: string) {
  const args = { today: date };
  const watch = convex.watchQuery(api.views.today, args);
  const save = () => {
    const value = watch.localQueryResult();
    if (value) remember(`${getFunctionName(api.views.today)} ${JSON.stringify(args)}`, value);
  };
  const stop = watch.onUpdate(save);
  setTimeout(stop, LINGER_MS);
}

export function useTodayView() {
  const { today } = useClock();
  return useLive(api.views.today, { today }, true);
}

/** Any day as Today shows it; `date` is that day. */
export function useDayView(date: string) {
  return useLive(api.views.today, { today: date }, true);
}

/** Open things due on each day from start to end, and how many have no day. */
export function useDue(start: string, end: string) {
  const { today } = useClock();
  return useLive(api.views.due, { start, end, today }, true);
}

export function useWeekView(start: string) {
  const { today } = useClock();
  return useLive(api.views.week, { start, today });
}

/** The Inbox's tasks, and `older`: leftovers too old for Today's earlier window. */
export function useInboxView() {
  const { today } = useClock();
  return useLive(api.views.inbox, { today }, true);
}

export function useGoals() {
  const { today } = useClock();
  return useLive(api.views.goals, { today });
}

export function useTrashView() {
  return useLive(api.views.trash, {});
}

export function useSpaceView(id: Id<"spaces">) {
  const { today } = useClock();
  return useLive(api.views.space, { id, today });
}

export function useProgressView() {
  const { today } = useClock();
  return useLive(api.views.progress, { today });
}

export function useSpaces() {
  return useLive(api.views.spaces, {}, true);
}

export function useTaskDoc(id: Id<"tasks">) {
  return useLive(api.views.task, { id });
}

export function useProfile() {
  return useLive(api.account.profile, {}, true);
}

export function useAccessTokens() {
  return useLive(api.account.tokens, {});
}

/** The Ask conversation, oldest first. */
export function useAsks() {
  return useLive(api.assistant.asks, {});
}

/** What agents did over the last `days` days, today included, newest first. */
export function useActivity(days: number) {
  const { today } = useClock();
  return useLive(api.assistant.activity, { today, days });
}
