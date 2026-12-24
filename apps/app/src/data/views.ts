// The screens' queries. Each starts once Clerk says someone is signed in; the client holds it
// until it has the token (data/convex.ts), so the two reach Convex together and no query runs
// signed out. `undefined` means loading.

import { useAuth } from "@clerk/expo";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@kriyan/convex/api";
import type { Id } from "@kriyan/convex/dataModel";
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

export function useTodayView() {
  const { today } = useClock();
  return useQuery(api.views.today, useAuthed() ? { today } : "skip");
}

/** Any day as Today shows it; `date` is that day. */
export function useDayView(date: string) {
  return useQuery(api.views.today, useAuthed() ? { today: date } : "skip");
}

/** Open things due on each day from start to end, and how many have no day. */
export function useDue(start: string, end: string) {
  const { today } = useClock();
  return useQuery(api.views.due, useAuthed() ? { start, end, today } : "skip");
}

export function useWeekView(start: string) {
  const { today } = useClock();
  return useQuery(api.views.week, useAuthed() ? { start, today } : "skip");
}

/** The Inbox's tasks, and `older`: leftovers too old for Today's earlier window. */
export function useInboxView() {
  const { today } = useClock();
  return useQuery(api.views.inbox, useAuthed() ? { today } : "skip");
}

export function useGoals() {
  const { today } = useClock();
  return useQuery(api.views.goals, useAuthed() ? { today } : "skip");
}

export function useTrashView() {
  return useQuery(api.views.trash, useAuthed() ? {} : "skip");
}

export function useSpaceView(id: Id<"spaces">) {
  const { today } = useClock();
  return useQuery(api.views.space, useAuthed() ? { id, today } : "skip");
}

export function useProgressView() {
  const { today } = useClock();
  return useQuery(api.views.progress, useAuthed() ? { today } : "skip");
}

export function useSpaces() {
  return useQuery(api.views.spaces, useAuthed() ? {} : "skip");
}

export function useTaskDoc(id: Id<"tasks">) {
  return useQuery(api.views.task, useAuthed() ? { id } : "skip");
}

export function useProfile() {
  return useQuery(api.account.profile, useAuthed() ? {} : "skip");
}

export function useAccessTokens() {
  return useQuery(api.account.tokens, useAuthed() ? {} : "skip");
}

/** The Ask conversation, oldest first. */
export function useAsks() {
  return useQuery(api.assistant.asks, useAuthed() ? {} : "skip");
}

/** What agents did over the last `days` days, today included, newest first. */
export function useActivity(days: number) {
  const { today } = useClock();
  return useQuery(api.assistant.activity, useAuthed() ? { today, days } : "skip");
}
