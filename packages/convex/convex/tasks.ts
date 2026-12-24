// Task mutations for the signed-in person. The rules live in model/tasks.ts.

import { v } from "convex/values";
import type { SeriesUndo } from "@kriyan/core/repeat";
import { mutation } from "./_generated/server";
import { requireOwner } from "./model/owner";
import * as Tasks from "./model/tasks";
import * as Focus from "./model/focus";
import { reminderV, repeatV, seriesUndoV, stepV } from "./validators";

const fields = {
  title: v.string(),
  spaceId: v.optional(v.id("spaces")),
  date: v.optional(v.string()),
  time: v.optional(v.number()),
  length: v.optional(v.number()),
  deadline: v.optional(v.string()),
  dueTime: v.optional(v.number()),
  repeat: v.optional(repeatV),
  reminders: v.optional(v.array(reminderV)),
  note: v.optional(v.string()),
  steps: v.optional(v.array(stepV)),
  event: v.optional(v.boolean()),
  goalId: v.optional(v.id("goals")),
  prepFor: v.optional(v.id("tasks")),
};

const nullable = <T extends Parameters<typeof v.optional>[0]>(validator: T) =>
  v.optional(v.union(validator, v.null()));

/**
 * On a repeating task, the day the person was looking at, so that day's occurrence is the one that
 * changes. Android 3.1 and older don't send it and mean the earliest open one.
 */
const on = v.optional(v.string());

export const add = mutation({
  args: fields,
  handler: async (ctx, args) => Tasks.createTask(ctx, await requireOwner(ctx), args),
});

/** Quick add: one sentence, parsed on the server with the same grammar as everywhere else. */
export const addText = mutation({
  args: {
    text: v.string(),
    spaceId: v.optional(v.id("spaces")),
    date: v.optional(v.string()),
    /** The device's today, so "tomorrow" is the day its preview showed. Older apps leave it out. */
    today: v.optional(v.string()),
  },
  handler: async (ctx, { text, spaceId, date, today }) =>
    Tasks.addFromText(ctx, await requireOwner(ctx), text, {
      source: "app",
      ...(today !== undefined ? { today } : {}),
      defaults: { ...(spaceId ? { spaceId } : {}), ...(date ? { date } : {}) },
    }),
});

export const update = mutation({
  args: {
    id: v.id("tasks"),
    title: v.optional(v.string()),
    spaceId: nullable(v.id("spaces")),
    date: nullable(v.string()),
    time: nullable(v.number()),
    length: nullable(v.number()),
    deadline: nullable(v.string()),
    dueTime: nullable(v.number()),
    repeat: nullable(repeatV),
    reminders: nullable(v.array(reminderV)),
    note: nullable(v.string()),
    steps: nullable(v.array(stepV)),
    event: nullable(v.boolean()),
    goalId: nullable(v.id("goals")),
    prepFor: nullable(v.id("tasks")),
    on,
  },
  // Returns what `undoDays` takes when it changed a repeat's days.
  handler: async (ctx, { id, on, ...patch }) =>
    Tasks.updateTask(ctx, await requireOwner(ctx), id, patch, on !== undefined ? { on } : {}),
});

/** Records a Focus session when it ends; `date` is the person's today. */
export const logFocus = mutation({
  args: { taskId: v.optional(v.id("tasks")), minutes: v.number(), date: v.string() },
  handler: async (ctx, args) => Focus.logFocus(ctx, await requireOwner(ctx), args),
});

const completionV = v.object({
  date: v.union(v.string(), v.null()),
  completionId: v.id("completions"),
  finished: v.boolean(),
  next: v.union(v.string(), v.null()),
});

export const complete = mutation({
  // `date`: the date the row showed, so a second tap can't tick a repeat's next occurrence.
  args: { id: v.id("tasks"), date: nullable(v.string()) },
  returns: completionV,
  handler: async (ctx, { id, date }) => Tasks.completeTask(ctx, await requireOwner(ctx), id, date),
});

export const undoComplete = mutation({
  args: { id: v.id("tasks"), completion: completionV },
  handler: async (ctx, { id, completion }) =>
    Tasks.undoComplete(ctx, await requireOwner(ctx), id, completion),
});

export const skip = mutation({
  args: { id: v.id("tasks"), on },
  returns: v.object({
    date: v.union(v.string(), v.null()),
    next: v.union(v.string(), v.null()),
    undo: v.optional(seriesUndoV),
  }),
  handler: async (
    ctx,
    { id, on },
  ): Promise<{ date: string | null; next: string | null; undo?: SeriesUndo }> => {
    const { undo, ...skipped } = await Tasks.skipOccurrence(ctx, await requireOwner(ctx), id, on);
    // Only a caller that sends `on` knows to give `undo` back to undoDays.
    return on !== undefined && undo ? { ...skipped, undo } : skipped;
  },
});

export const reopen = mutation({
  args: { id: v.id("tasks") },
  handler: async (ctx, { id }) => Tasks.reopenTask(ctx, await requireOwner(ctx), id),
});

export const remove = mutation({
  args: { id: v.id("tasks") },
  handler: async (ctx, { id }) => Tasks.deleteTask(ctx, await requireOwner(ctx), id),
});

export const restore = mutation({
  args: { id: v.id("tasks") },
  handler: async (ctx, { id }) => Tasks.restoreTask(ctx, await requireOwner(ctx), id),
});

export const move = mutation({
  args: { ids: v.array(v.id("tasks")), date: v.union(v.string(), v.null()), time: nullable(v.number()), on },
  handler: async (ctx, { ids, date, time, on }) =>
    Tasks.moveTasks(ctx, await requireOwner(ctx), ids, {
      date,
      ...(time !== undefined ? { time } : {}),
      ...(on !== undefined ? { on } : {}),
    }),
});

/** Undo for a move or a skip on repeating tasks: takes the `undo` each returned. */
export const undoDays = mutation({
  args: { tasks: v.array(v.object({ _id: v.id("tasks"), undo: seriesUndoV })) },
  handler: async (ctx, { tasks }) => {
    const ownerId = await requireOwner(ctx);
    for (const { _id, undo } of tasks) await Tasks.undoDays(ctx, ownerId, _id, undo);
  },
});

/** Moves what's still open today to tomorrow; returns where each was, for Undo. */
export const closeDay = mutation({
  args: { today: v.string() },
  handler: async (ctx, { today }) => Tasks.closeDay(ctx, await requireOwner(ctx), today),
});

export const settleProposals = mutation({
  args: { accept: v.boolean(), ids: v.optional(v.array(v.id("tasks"))) },
  handler: async (ctx, { accept, ids }) => Tasks.settleProposals(ctx, await requireOwner(ctx), accept, ids),
});
