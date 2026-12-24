// The task operations. The app's mutations and the agent API both call these, so a rule
// lives in one place: validation, repeats, reminders, completion and undo.

import { ConvexError } from "convex/values";
import { addDays, diffDays, isCivilDate, todayIn } from "@kriyan/core/dates";
import { formatDay } from "@kriyan/core/format";
import { firstOccurrence, parseTask } from "@kriyan/core/parse";
import {
  closeOccurrence,
  MAX_EXCEPTIONS,
  moveEarliest,
  moveOccurrence,
  occurrenceOn,
  openOccurrences,
  sameRepeat,
  seriesOf,
  seriesUndo,
  startAgain,
  timeOn,
  undoSeries,
  validateRepeat,
  withinLimit,
  withoutOwnTimes,
  type Repeat,
  type Series,
  type SeriesUndo,
} from "@kriyan/core/repeat";
import { validateReminder, type Reminder } from "@kriyan/core/reminders";
import { staysOnItsDay } from "@kriyan/core/today";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { getProfile, owned } from "./owner";
import { scheduleReminders, cancelReminders } from "./reminders";
import { resolveSpacePath } from "./spaces";

export interface TaskFields {
  title: string;
  spaceId?: Id<"spaces">;
  date?: string;
  time?: number;
  length?: number;
  deadline?: string;
  /** Minutes after midnight on the deadline; needs a deadline. */
  dueTime?: number;
  repeat?: Repeat;
  reminders?: Reminder[];
  note?: string;
  steps?: Step[];
  event?: boolean;
  goalId?: Id<"goals">;
  /** The test this one prepares for (a study session before an exam). */
  prepFor?: Id<"tasks">;
  /** The agent's source id, unique per owner (see findByExternalId). */
  externalId?: string;
}

export interface Step {
  title: string;
  done: boolean;
}

const MAX_STEPS = 50;

/** A patch: `null` clears a field, `undefined` leaves it alone. */
export type TaskPatch = { [K in keyof TaskFields]?: TaskFields[K] | null };

/** What `null` clears a field to: optional fields go away, required ones go back to empty. */
const CLEARED: { [K in keyof TaskFields]?: TaskFields[K] } = { reminders: [], event: false };

const MAX_REMINDERS = 10;

/** A task's reminders, or the defaults a new task gets: at most 10, each one valid. */
export function checkReminders(reminders: Reminder[]): void {
  if (reminders.length > MAX_REMINDERS)
    throw new ConvexError(`A task can have up to ${MAX_REMINDERS} reminders.`);
  for (const r of reminders) {
    const problem = validateReminder(r);
    if (problem) throw new ConvexError(problem);
  }
}

function check(fields: Partial<TaskFields>) {
  if (fields.title !== undefined) {
    if (!fields.title.trim()) throw new ConvexError("Give the task a title.");
    if (fields.title.length > 500) throw new ConvexError("Keep the title under 500 characters.");
  }
  for (const key of ["date", "deadline"] as const) {
    const value = fields[key];
    if (value !== undefined && !isCivilDate(value))
      throw new ConvexError(`The ${key} must be a date like 2026-10-13.`);
  }
  if (
    fields.time !== undefined &&
    (!Number.isInteger(fields.time) || fields.time < 0 || fields.time > 1439)
  ) {
    throw new ConvexError("The time must be within the day.");
  }
  if (
    fields.dueTime !== undefined &&
    (!Number.isInteger(fields.dueTime) || fields.dueTime < 0 || fields.dueTime > 1439)
  ) {
    throw new ConvexError("The due time must be within the day, in minutes after midnight.");
  }
  if (fields.externalId !== undefined && (!fields.externalId.trim() || fields.externalId.length > 200))
    throw new ConvexError("The externalId must be 1 to 200 characters.");
  if (
    fields.length !== undefined &&
    (!Number.isInteger(fields.length) || fields.length < 1 || fields.length > 1440)
  ) {
    throw new ConvexError("The length must be from 1 minute to 24 hours.");
  }
  if (fields.repeat) {
    const problem = validateRepeat(fields.repeat);
    if (problem) throw new ConvexError(problem);
  }
  if (fields.reminders) checkReminders(fields.reminders);
  if (fields.note !== undefined && fields.note.length > 50_000)
    throw new ConvexError("Notes can be up to 50,000 characters.");
  if (fields.steps) {
    if (fields.steps.length > MAX_STEPS) throw new ConvexError(`A task can have up to ${MAX_STEPS} steps.`);
    for (const step of fields.steps) {
      if (!step.title.trim()) throw new ConvexError("Give each step a title.");
      if (step.title.length > 200) throw new ConvexError("Keep each step under 200 characters.");
    }
  }
}

const NO_DEADLINE = "A due time needs a deadline: send the deadline with it.";

/** The task with this externalId, deleted or not, or null. */
export async function findByExternalId(
  ctx: QueryCtx,
  ownerId: string,
  externalId: string,
): Promise<Doc<"tasks"> | null> {
  return await ctx.db
    .query("tasks")
    .withIndex("by_owner_and_externalId", (q) => q.eq("ownerId", ownerId).eq("externalId", externalId.trim()))
    .first();
}

async function checkExternalId(ctx: QueryCtx, ownerId: string, externalId: string, self?: Id<"tasks">) {
  const taken = await findByExternalId(ctx, ownerId, externalId);
  if (taken && taken._id !== self)
    throw new ConvexError(
      `Another task already has the externalId "${externalId.trim()}"; upsert_tasks updates it instead.`,
    );
}

async function checkRefs(
  ctx: MutationCtx,
  ownerId: string,
  fields: { spaceId?: Id<"spaces"> | null; goalId?: Id<"goals"> | null; prepFor?: Id<"tasks"> | null },
  self?: Id<"tasks">,
) {
  if (fields.spaceId) owned(await ctx.db.get(fields.spaceId), ownerId, "space");
  if (fields.goalId) owned(await ctx.db.get(fields.goalId), ownerId, "goal");
  if (fields.prepFor) {
    if (fields.prepFor === self) throw new ConvexError("A task can't prepare for itself.");
    owned(await ctx.db.get(fields.prepFor), ownerId, "task to prepare for");
  }
}

export async function createTask(
  ctx: MutationCtx,
  ownerId: string,
  fields: TaskFields,
  options: { source: "app" | "agent"; proposedBy?: string; addedBy?: string } = { source: "app" },
): Promise<Id<"tasks">> {
  check(fields);
  if (fields.dueTime !== undefined && !fields.deadline) throw new ConvexError(NO_DEADLINE);
  await checkRefs(ctx, ownerId, fields);
  if (fields.externalId !== undefined) await checkExternalId(ctx, ownerId, fields.externalId);
  const profile = await getProfile(ctx, ownerId);
  let date = fields.date;
  if (fields.repeat && !date) date = firstOccurrence(fields.repeat, todayIn(profile.timeZone));
  // A time with no day would never show on a day or ring: it means today, as in quick add.
  else if (fields.time !== undefined && !date) date = todayIn(profile.timeZone);
  const reminders = fields.reminders ?? (fields.time !== undefined ? profile.defaultReminders : []);
  const id = await ctx.db.insert("tasks", {
    ownerId,
    title: fields.title.trim(),
    ...(fields.spaceId ? { spaceId: fields.spaceId } : {}),
    ...(date ? { date } : {}),
    ...(fields.time !== undefined ? { time: fields.time } : {}),
    ...(fields.length !== undefined ? { length: fields.length } : {}),
    ...(fields.deadline ? { deadline: fields.deadline } : {}),
    ...(fields.dueTime !== undefined ? { dueTime: fields.dueTime } : {}),
    ...(fields.repeat ? { repeat: fields.repeat, repeatFirst: date } : {}),
    reminders,
    ...(fields.note ? { note: fields.note } : {}),
    ...(fields.steps?.length ? { steps: fields.steps.map((st) => ({ ...st, title: st.title.trim() })) } : {}),
    event: fields.event ?? false,
    ...(fields.goalId ? { goalId: fields.goalId } : {}),
    ...(fields.prepFor ? { prepFor: fields.prepFor } : {}),
    order: Date.now(),
    source: options.source,
    ...(options.proposedBy ? { proposedBy: options.proposedBy } : {}),
    ...(options.addedBy ? { addedBy: options.addedBy } : {}),
    ...(fields.externalId !== undefined ? { externalId: fields.externalId.trim() } : {}),
  });
  await scheduleReminders(ctx, id);
  return id;
}

/**
 * The today a sentence was typed on. The device's own wins, because the profile's time zone may
 * be another device's; one more than a day out is a wrong clock or a long-delayed save.
 */
function typedOn(today: string | undefined, timeZone: string): string {
  const here = todayIn(timeZone);
  if (today === undefined) return here;
  if (!isCivilDate(today)) throw new ConvexError("Send today as YYYY-MM-DD.");
  return Math.abs(diffDays(today, here)) <= 1 ? today : here;
}

/** Quick add: one sentence becomes a task, creating the #space if it doesn't exist yet. */
export async function addFromText(
  ctx: MutationCtx,
  ownerId: string,
  text: string,
  options: {
    source: "app" | "agent";
    defaults?: Partial<TaskFields>;
    addedBy?: string;
    today?: string;
  } = { source: "app" },
): Promise<Id<"tasks">> {
  const profile = await getProfile(ctx, ownerId);
  const parsed = parseTask(text, typedOn(options.today, profile.timeZone));
  const spaceId = parsed.spaceName
    ? await resolveSpacePath(ctx, ownerId, parsed.spaceName)
    : options.defaults?.spaceId;
  return await createTask(
    ctx,
    ownerId,
    {
      ...options.defaults,
      title: parsed.title || text.trim(),
      ...(spaceId ? { spaceId } : {}),
      ...(parsed.date ? { date: parsed.date } : {}),
      ...(parsed.time !== undefined ? { time: parsed.time } : {}),
      ...(parsed.length !== undefined ? { length: parsed.length } : {}),
      ...(parsed.deadline ? { deadline: parsed.deadline } : {}),
      ...(parsed.dueTime !== undefined ? { dueTime: parsed.dueTime } : {}),
      ...(parsed.repeat ? { repeat: parsed.repeat } : {}),
      ...(parsed.reminders.length ? { reminders: parsed.reminders } : {}),
    },
    { source: options.source, ...(options.addedBy ? { addedBy: options.addedBy } : {}) },
  );
}

/** What a task stores of its series. `undefined` clears a field. */
function daysOf(series: Series, today: string): Pick<Doc<"tasks">, "date" | "repeatFrom" | "exceptions"> {
  const kept = withinLimit(series, today);
  if (!kept)
    throw new ConvexError(
      `A repeat can have up to ${MAX_EXCEPTIONS} changed days. Change the repeat instead.`,
    );
  return { date: kept.date, repeatFrom: kept.repeatFrom, exceptions: kept.exceptions };
}

/** What put a repeat's days where they are now, for Undo; undefined when the rule itself changed. */
export function undoOf(was: Doc<"tasks">, now: Doc<"tasks">): SeriesUndo | undefined {
  const [before, after] = [seriesOf(was), seriesOf(now)];
  if (!before || !after || !sameRepeat(before.repeat, after.repeat)) return undefined;
  return seriesUndo(before, after);
}

/** Takes back one change to a repeat's days, and leaves what changed since. */
export async function undoDays(
  ctx: MutationCtx,
  ownerId: string,
  id: Id<"tasks">,
  undo: SeriesUndo,
): Promise<void> {
  const task = owned(await ctx.db.get(id), ownerId, "task");
  const series = seriesOf(task);
  if (!series) return;
  const dates = [undo.from, undo.until, ...undo.was.flatMap((w) => [w.on, w.exception?.to ?? w.on])];
  if (!dates.every(isCivilDate)) throw new ConvexError("Those aren't the days this task was on.");
  const today = todayIn((await getProfile(ctx, ownerId)).timeZone);
  await ctx.db.patch(id, daysOf(undoSeries(series, undo), today));
  await scheduleReminders(ctx, id);
}

/**
 * Changes a task's fields. On a repeating task a new date moves one occurrence: the one on `on`,
 * the day the person was looking at, or the earliest open one without it. A time sent with that
 * move, or with `oneDay`, is that day's alone; otherwise a time is the whole series'.
 */
export async function updateTask(
  ctx: MutationCtx,
  ownerId: string,
  id: Id<"tasks">,
  patch: TaskPatch,
  { on, oneDay = on !== undefined }: { on?: string; oneDay?: boolean } = {},
): Promise<SeriesUndo | undefined> {
  const task = owned(await ctx.db.get(id), ownerId, "task");
  const set: Partial<TaskFields> = {};
  for (const [k, v] of Object.entries(patch))
    if (v !== null && v !== undefined) (set as Record<string, unknown>)[k] = v;
  check(set);
  await checkRefs(ctx, ownerId, patch, id);
  if (set.externalId !== undefined) await checkExternalId(ctx, ownerId, set.externalId, id);
  const next: Partial<Doc<"tasks">> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    (next as Record<string, unknown>)[k] =
      v === null
        ? CLEARED[k as keyof TaskFields]
        : k === "title" || k === "externalId"
          ? String(v).trim()
          : v;
  }
  // A due time belongs to its deadline: clearing the deadline clears the time too.
  if (patch.deadline === null && patch.dueTime === undefined) next.dueTime = undefined;
  const deadline = patch.deadline === null ? undefined : (patch.deadline ?? task.deadline);
  const dueTime =
    patch.dueTime === null || (patch.deadline === null && patch.dueTime === undefined)
      ? undefined
      : (patch.dueTime ?? task.dueTime);
  if (dueTime !== undefined && !deadline) throw new ConvexError(NO_DEADLINE);
  const repeat = patch.repeat === null ? undefined : (patch.repeat ?? task.repeat);
  const date = patch.date === null ? undefined : (patch.date ?? task.date);
  if (repeat && !date) throw new ConvexError("A repeating task needs a date.");
  // A new rule starts on the task's date, with no changed days. Saving the same rule again changes
  // nothing: the anchor stays, so the next one still lands on its usual day and "6 times" keeps
  // counting from the start.
  const newRule = patch.repeat !== undefined && !sameRepeat(patch.repeat ?? undefined, task.repeat);
  if (newRule || (repeat && !task.repeatFirst)) next.repeatFirst = repeat ? date : undefined;
  const series = seriesOf(task);
  if (newRule) {
    next.repeatFrom = undefined;
    next.exceptions = undefined;
    // What's left of a stopped repeat is the one day it's on, at that day's time.
    if (!repeat && patch.time === undefined) next.time = timeOn(task, task.date);
  } else if (series) {
    const today = todayIn((await getProfile(ctx, ownerId)).timeZone);
    let days = series;
    let time = patch.time;
    if (patch.date) {
      const own = oneDay || patch.date !== task.date ? time : undefined;
      if (own !== undefined) {
        delete next.time;
        time = undefined;
      }
      days = moveDay(task, days, on, patch.date, own, today);
    }
    if (time !== undefined) days = withoutOwnTimes(days);
    Object.assign(next, daysOf(days, today));
  }
  await ctx.db.patch(id, next);
  await scheduleReminders(ctx, id);
  return undoOf(task, { ...task, ...next });
}

function moveDay(
  task: Doc<"tasks">,
  series: Series,
  on: string | undefined,
  to: string,
  time: number | null | undefined,
  today: string,
): Series {
  if (on === undefined) return moveEarliest(series, to, time);
  const seen = isCivilDate(on) ? occurrenceOn(series, on) : null;
  if (!seen)
    throw new ConvexError(
      `${task.title} isn't on ${isCivilDate(on) ? formatDay(on, today) : on} any more, so it wasn't moved.`,
    );
  return moveOccurrence(series, seen.on, to, time);
}

/** The next open day after `date`, or the earliest one left. "After done" has just one. */
function nextOpen(left: Series, date: string): string {
  if (!left.repeat.fromCompletion) for (const o of openOccurrences(left, addDays(date, 1))) return o.date;
  return left.date;
}

export interface Completion {
  /** The occurrence that was done, so undo can put it back. */
  date: string | null;
  completionId: Id<"completions">;
  finished: boolean;
  /** Where a repeating task moved to; null when it finished. */
  next: string | null;
}

/**
 * Ticks a task off. A repeating task moves to its next date; it finishes when the repeat ends.
 * `at` is the date the caller saw it on, and that day's occurrence is the one ticked. When nothing
 * is open there, the tick was a retry or a second tap, and ticking again would skip a repeat's next
 * occurrence, so it's refused.
 */
export async function completeTask(
  ctx: MutationCtx,
  ownerId: string,
  id: Id<"tasks">,
  at?: string | null,
): Promise<Completion> {
  const task = owned(await ctx.db.get(id), ownerId, "task");
  if (task.doneAt !== undefined) throw new ConvexError("That task is already done.");
  const profile = await getProfile(ctx, ownerId);
  const today = todayIn(profile.timeZone);
  const series = seriesOf(task);
  const seen =
    series && (at === undefined || isCivilDate(at ?? "")) ? occurrenceOn(series, at ?? series.date) : null;
  if (at !== undefined && at !== (task.date ?? null) && !seen)
    throw new ConvexError(
      task.date
        ? `That task is on ${formatDay(task.date, today)} now, so it wasn't ticked off again.`
        : "That task moved to the Inbox, so it wasn't ticked off.",
    );
  const date = seen?.date ?? task.date ?? today;
  const completionId = await ctx.db.insert("completions", {
    ownerId,
    taskId: id,
    ...(task.spaceId ? { spaceId: task.spaceId } : {}),
    date,
    doneOn: today,
    minutes: task.length ?? 0,
  });
  // "After done for 5 times" can only tell it's finished by counting the times it was done.
  const counted = task.repeat?.fromCompletion && task.repeat.end?.kind === "count";
  const timesDone = counted
    ? (
        await ctx.db
          .query("completions")
          .withIndex("by_taskId_and_date", (q) => q.eq("taskId", id))
          .take(1000)
      ).length
    : 1;
  const left = series && seen ? closeOccurrence(series, seen.on, today, timesDone) : null;
  if (left) await ctx.db.patch(id, daysOf(left, today));
  else await ctx.db.patch(id, { doneAt: Date.now() });
  const time = timeOn(task, date);
  const undo = left ? undoOf(task, (await ctx.db.get(id))!) : undefined;
  if (undo || time !== task.time)
    await ctx.db.patch(completionId, {
      ...(undo ? { undo } : {}),
      ...(time !== task.time ? { time: time ?? null } : {}),
    });
  const next = left ? nextOpen(left, date) : null;
  await countTowardsGoal(ctx, task, 1);
  await scheduleReminders(ctx, id);
  return { date: seen?.date ?? task.date ?? null, completionId, finished: !next, next };
}

/**
 * Skips one occurrence of a repeating task without counting it as done: the one on `on`, the day
 * the person was looking at, or the earliest open one. Review's "Let it go" uses this for repeats,
 * where deleting would end the whole series. Returns the date it was on, and what Undo takes.
 */
export async function skipOccurrence(
  ctx: MutationCtx,
  ownerId: string,
  id: Id<"tasks">,
  on?: string | null,
): Promise<{ date: string | null; next: string | null; undo?: SeriesUndo }> {
  const task = owned(await ctx.db.get(id), ownerId, "task");
  if (!task.repeat) throw new ConvexError("Only a repeating task has an occurrence to skip.");
  const profile = await getProfile(ctx, ownerId);
  const today = todayIn(profile.timeZone);
  const series = seriesOf(task);
  const seen =
    series && (on === undefined || isCivilDate(on ?? "")) ? occurrenceOn(series, on ?? series.date) : null;
  // Like a tick: a retried call must not skip the next occurrence too.
  if (!series || !seen)
    throw new ConvexError(
      task.date
        ? `That task is on ${formatDay(task.date, today)} now, so nothing was skipped.`
        : "That task has no date now, so nothing was skipped.",
    );
  const left = closeOccurrence(series, seen.on, today);
  // The last occurrence of a repeat that has ended: there's nothing after it, so it goes to
  // Recently deleted, where Undo (restore) can bring it back.
  if (left) await ctx.db.patch(id, daysOf(left, today));
  else await ctx.db.patch(id, { deletedAt: Date.now() });
  await scheduleReminders(ctx, id);
  const undo = left ? undoOf(task, (await ctx.db.get(id))!) : undefined;
  return { date: seen.date, next: left ? nextOpen(left, seen.date) : null, ...(undo ? { undo } : {}) };
}

/** Undoes `completeTask`. Undoing twice (a double tap) changes nothing the second time. */
export async function undoComplete(
  ctx: MutationCtx,
  ownerId: string,
  id: Id<"tasks">,
  completion: Pick<Completion, "date" | "completionId">,
): Promise<void> {
  const task = owned(await ctx.db.get(id), ownerId, "task");
  const row = await ctx.db.get(completion.completionId);
  if (!row || row.ownerId !== ownerId || row.taskId !== id) return;
  // The task goes back to the date it was done on, or to no date if it had none.
  if (completion.date !== null && completion.date !== row.date)
    throw new ConvexError("That isn't the date this task was done on.");
  await ctx.db.delete(row._id);
  const series = completion.date === null ? null : seriesOf(task);
  // The tick that finished a repeat left its days alone, so only the finish is undone.
  const back = !series
    ? { date: completion.date ?? undefined }
    : row.undo
      ? daysOf(undoSeries(series, row.undo), todayIn((await getProfile(ctx, ownerId)).timeZone))
      : task.doneAt !== undefined
        ? {}
        : daysOf(startAgain(series, row.date), row.date);
  await ctx.db.patch(id, { doneAt: undefined, ...back });
  await countTowardsGoal(ctx, task, -1);
  await scheduleReminders(ctx, id);
}

/** Reopens a finished task (from the Done list, not as an undo), taking back what the tick counted. */
export async function reopenTask(ctx: MutationCtx, ownerId: string, id: Id<"tasks">): Promise<void> {
  const task = owned(await ctx.db.get(id), ownerId, "task");
  if (task.doneAt === undefined)
    throw new ConvexError(
      task.repeat
        ? "That task isn't done: a repeat moves to its next date when it's ticked off. Undo the tick instead."
        : "That task isn't done.",
    );
  const [last] = await ctx.db
    .query("completions")
    .withIndex("by_taskId_and_date", (q) => q.eq("taskId", id))
    .order("desc")
    .take(1);
  if (last) await ctx.db.delete(last._id);
  await ctx.db.patch(id, { doneAt: undefined });
  await countTowardsGoal(ctx, task, -1);
  await scheduleReminders(ctx, id);
}

/** A tick on a task linked to a "tasks" goal moves the goal by one. */
async function countTowardsGoal(ctx: MutationCtx, task: Doc<"tasks">, by: 1 | -1) {
  if (!task.goalId) return;
  const goal = await ctx.db.get(task.goalId);
  if (goal && goal.kind === "tasks")
    await ctx.db.patch(goal._id, { current: Math.max(0, goal.current + by) });
}

/** Deletes at once; `restoreTask` brings it back (the app shows Undo). */
export async function deleteTask(ctx: MutationCtx, ownerId: string, id: Id<"tasks">): Promise<void> {
  owned(await ctx.db.get(id), ownerId, "task");
  await ctx.db.patch(id, { deletedAt: Date.now() });
  await cancelReminders(ctx, id);
}

export async function restoreTask(ctx: MutationCtx, ownerId: string, id: Id<"tasks">): Promise<void> {
  const task = await ctx.db.get(id);
  if (!task || task.ownerId !== ownerId) throw new ConvexError("That task doesn't exist or isn't yours.");
  await ctx.db.patch(id, { deletedAt: undefined });
  await scheduleReminders(ctx, id);
}

/**
 * Moves tasks to a day (and optionally a time). Moving a repeating task moves only one occurrence:
 * the one on `on`, or the earliest open one. Returns what Undo takes for each repeating task.
 */
export async function moveTasks(
  ctx: MutationCtx,
  ownerId: string,
  ids: Id<"tasks">[],
  to: { date: string | null; time?: number | null; on?: string },
): Promise<{ _id: Id<"tasks">; undo: SeriesUndo }[]> {
  const undos: { _id: Id<"tasks">; undo: SeriesUndo }[] = [];
  for (const id of ids) {
    const undo = await updateTask(
      ctx,
      ownerId,
      id,
      { date: to.date, ...(to.time !== undefined ? { time: to.time } : {}) },
      { ...(to.on !== undefined ? { on: to.on } : {}), oneDay: true },
    );
    if (undo) undos.push({ _id: id, undo });
  }
  return undos;
}

/** Where a task was before a move, so the move can be undone. */
export interface Placement {
  _id: Id<"tasks">;
  title: string;
  date: string | null;
  time: number | null;
  /** For a repeating task: what `undoDays` takes. */
  undo?: SeriesUndo;
}

/**
 * Closes the day: what's still open today moves to tomorrow, keeping its time. Events and
 * birthdays stay (see staysOnItsDay) and so do an agent's proposals, which wait for a yes.
 */
export async function closeDay(ctx: MutationCtx, ownerId: string, today: string): Promise<Placement[]> {
  if (!isCivilDate(today)) throw new ConvexError("Send today as YYYY-MM-DD.");
  const left = (
    await ctx.db
      .query("tasks")
      .withIndex("by_owner_and_date", (q) => q.eq("ownerId", ownerId).eq("date", today))
      .take(500)
  ).filter(
    (t) =>
      t.deletedAt === undefined && t.doneAt === undefined && !staysOnItsDay(t) && t.proposedBy === undefined,
  );
  const undos = await moveTasks(
    ctx,
    ownerId,
    left.map((t) => t._id),
    { date: addDays(today, 1), on: today },
  );
  return left.map((t) => {
    const undo = undos.find((u) => u._id === t._id)?.undo;
    const time = timeOn(t, t.date) ?? null;
    return { _id: t._id, title: t.title, date: t.date ?? null, time, ...(undo ? { undo } : {}) };
  });
}

/** Accepts or discards an agent's proposed tasks. */
export async function settleProposals(
  ctx: MutationCtx,
  ownerId: string,
  accept: boolean,
  ids?: Id<"tasks">[],
): Promise<number> {
  const rows = ids
    ? (await Promise.all(ids.map((id) => ctx.db.get(id)))).filter(
        (t): t is Doc<"tasks"> => !!t && t.ownerId === ownerId && t.proposedBy !== undefined,
      )
    : (
        await ctx.db
          .query("tasks")
          .withIndex("by_owner_and_proposedBy", (q) => q.eq("ownerId", ownerId).gt("proposedBy", ""))
          .take(200)
      ).filter((t) => t.deletedAt === undefined);
  for (const t of rows) {
    if (accept) {
      await ctx.db.patch(t._id, { proposedBy: undefined });
      // A proposal never rings; once it's part of the plan, its reminders do.
      await scheduleReminders(ctx, t._id);
    } else await ctx.db.patch(t._id, { deletedAt: Date.now() });
  }
  return rows.length;
}
