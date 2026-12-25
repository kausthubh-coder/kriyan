import { v } from "convex/values";
import { todayIn } from "@kriyan/core/dates";
import { reminderBody } from "@kriyan/core/format";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { getProfile } from "./model/owner";
import { scheduleReminders } from "./model/reminders";

type Reminder = { taskId: Id<"tasks">; fireAt: number; date?: string };

// `payload` serves this to `fire`; `due` calls the handler inside its own transaction.
const message = {
  args: { taskId: v.id("tasks"), fireAt: v.number(), date: v.optional(v.string()) },
  handler: async (ctx: QueryCtx, { taskId, fireAt, date }: Reminder) => {
    const task = await ctx.db.get(taskId);
    if (!task || task.deletedAt !== undefined || task.doneAt !== undefined) return null;
    const occurrence = date ?? task.date;
    if (!occurrence) return null;
    const { timeZone } = await getProfile(ctx, task.ownerId);
    const tokens = await ctx.db
      .query("pushTokens")
      .withIndex("by_owner", (q) => q.eq("ownerId", task.ownerId))
      .take(20);
    const browsers = await ctx.db
      .query("webPushSubscriptions")
      .withIndex("by_owner_and_endpoint", (q) => q.eq("ownerId", task.ownerId))
      .take(20);
    return {
      ownerId: task.ownerId,
      title: task.title,
      body: reminderBody({ date: occurrence, time: task.time }, todayIn(timeZone, fireAt)),
      tokens: tokens.map((t) => t.token),
      web: browsers.map((b) => ({ endpoint: b.endpoint, p256dh: b.p256dh, auth: b.auth })),
    };
  },
};
type Message = NonNullable<Awaited<ReturnType<typeof message.handler>>>;

export const payload = internalQuery(message);

/** This reminder has rung: its job goes, and the next occurrence gets its own. */
async function finishJob(ctx: MutationCtx, { taskId, fireAt }: Reminder): Promise<void> {
  const jobs = await ctx.db
    .query("reminderJobs")
    .withIndex("by_taskId", (q) => q.eq("taskId", taskId))
    .take(50);
  // The running job's row goes before anything is rescheduled, which would otherwise cancel it.
  for (const job of jobs) if (job.fireAt === fireAt) await ctx.db.delete(job._id);
  // That was the occurrence's last reminder: a repeating event's next occurrence gets its own.
  if (jobs.every((job) => job.fireAt === fireAt)) await scheduleReminders(ctx, taskId);
}

async function deleteTokens(ctx: MutationCtx, tokens: string[]): Promise<void> {
  for (const token of tokens) {
    const row = await ctx.db
      .query("pushTokens")
      .withIndex("by_token", (q) => q.eq("token", token))
      .unique();
    if (row) await ctx.db.delete(row._id);
  }
}

async function deleteBrowsers(ctx: MutationCtx, ownerId: string, endpoints: string[]): Promise<void> {
  for (const endpoint of endpoints) {
    const row = await ctx.db
      .query("webPushSubscriptions")
      .withIndex("by_owner_and_endpoint", (q) => q.eq("ownerId", ownerId).eq("endpoint", endpoint))
      .unique();
    if (row) await ctx.db.delete(row._id);
  }
}

export const forget = internalMutation({
  args: {
    taskId: v.id("tasks"),
    fireAt: v.number(),
    badTokens: v.array(v.string()),
    // Browsers the push service says are gone, for this owner only.
    ownerId: v.optional(v.string()),
    goneEndpoints: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { taskId, fireAt, badTokens, ownerId, goneEndpoints }) => {
    await finishJob(ctx, { taskId, fireAt });
    await deleteTokens(ctx, badTokens);
    if (ownerId !== undefined) await deleteBrowsers(ctx, ownerId, goneEndpoints ?? []);
  },
});

/** Phones and browsers their push service says are gone. */
export const dropDevices = internalMutation({
  args: { ownerId: v.string(), badTokens: v.array(v.string()), goneEndpoints: v.array(v.string()) },
  handler: async (ctx, { ownerId, badTokens, goneEndpoints }) => {
    await deleteTokens(ctx, badTokens);
    await deleteBrowsers(ctx, ownerId, goneEndpoints);
  },
});

/**
 * What a reminder's job runs when it comes due. Convex bills every function run and most
 * reminders have no device to ring, so this one mutation does all the bookkeeping and an
 * action starts only when there's something to send.
 */
export const due = internalMutation({
  args: { taskId: v.id("tasks"), fireAt: v.number(), date: v.string() },
  handler: async (ctx, reminder) => {
    const data = await message.handler(ctx, reminder);
    await finishJob(ctx, reminder);
    if (data && (data.tokens.length || data.web.length))
      await ctx.scheduler.runAfter(0, internal.reminders.send, {
        taskId: reminder.taskId,
        fireAt: reminder.fireAt,
        message: data,
      });
  },
});

/**
 * Sends one reminder through Expo's push service to phones and through Web Push to browsers.
 * Both are best effort; a missed push is not retried. Returns the devices that are gone.
 */
async function deliver(
  ctx: ActionCtx,
  { taskId, fireAt }: Reminder,
  data: Message,
): Promise<{ badTokens: string[]; goneEndpoints: string[] }> {
  const badTokens: string[] = [];
  if (data.tokens.length) {
    try {
      const response = await fetch("https://exp.host/--/api/v2/push/send", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(
          data.tokens.map((to) => ({
            to,
            title: data.title,
            body: data.body,
            sound: "default",
            channelId: "reminders",
            // Android's default ("normal") can hold a push until a sleeping phone wakes.
            priority: "high",
            data: { taskId },
          })),
        ),
      });
      if (response.ok) {
        const result = (await response.json()) as {
          data?: { status: string; details?: { error?: string } }[];
        };
        result.data?.forEach((r, i) => {
          if (r.details?.error === "DeviceNotRegistered") badTokens.push(data.tokens[i]!);
        });
      } else {
        console.error(`Expo push failed with ${response.status}`);
      }
    } catch (error) {
      // Carry on: the other devices and the cleanup after this don't depend on it.
      console.error(`Expo push failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  let goneEndpoints: string[] = [];
  if (data.web.length) {
    try {
      const result = await ctx.runAction(internal.webPush.send, {
        subscriptions: data.web,
        title: data.title,
        body: data.body,
        taskId,
        tag: `${taskId}:${fireAt}`,
      });
      goneEndpoints = result.gone;
    } catch (error) {
      // Carry on: the other devices and the cleanup after this don't depend on it.
      console.error(`Web push failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { badTokens, goneEndpoints };
}

export const send = internalAction({
  args: {
    taskId: v.id("tasks"),
    fireAt: v.number(),
    message: v.object({
      ownerId: v.string(),
      title: v.string(),
      body: v.string(),
      tokens: v.array(v.string()),
      web: v.array(v.object({ endpoint: v.string(), p256dh: v.string(), auth: v.string() })),
    }),
  },
  handler: async (ctx, { taskId, fireAt, message: data }) => {
    const gone = await deliver(ctx, { taskId, fireAt }, data);
    if (gone.badTokens.length || gone.goneEndpoints.length)
      await ctx.runMutation(internal.reminders.dropDevices, { ownerId: data.ownerId, ...gone });
  },
});

/** Jobs scheduled before `due` existed point here, so it stays until the last of them has rung. */
export const fire = internalAction({
  // `date` is the occurrence the reminder is for. Jobs scheduled before it existed leave it
  // out and mean the task's own date.
  args: { taskId: v.id("tasks"), fireAt: v.number(), date: v.optional(v.string()) },
  handler: async (ctx, { taskId, fireAt, date }) => {
    const data = await ctx.runQuery(internal.reminders.payload, {
      taskId,
      fireAt,
      ...(date ? { date } : {}),
    });
    const { badTokens, goneEndpoints } = data
      ? await deliver(ctx, { taskId, fireAt }, data)
      : { badTokens: [], goneEndpoints: [] };
    await ctx.runMutation(internal.reminders.forget, {
      taskId,
      fireAt,
      badTokens,
      ...(data && goneEndpoints.length ? { ownerId: data.ownerId, goneEndpoints } : {}),
    });
  },
});
