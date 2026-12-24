/// <reference types="vite/client" />
// What you type lands on the day and time you meant, and its reminder rings.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const ALICE = {
  tokenIdentifier: "https://clerk.test|user_alice",
  subject: "user_alice",
  issuer: "https://clerk.test",
};
const TODAY = "2026-10-13";

beforeEach(() => {
  vi.useFakeTimers();
  // Tuesday 13 October 2026, 12:00 UTC.
  vi.setSystemTime(new Date("2026-10-13T12:00:00Z"));
});
afterEach(() => vi.useRealTimers());

async function setup(timeZone = "UTC") {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity(ALICE);
  await alice.mutation(api.account.ensureProfile, { timeZone });
  /** Every reminder still to ring: its job's arguments, soonest first. */
  const pending = () =>
    t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect())
        .filter((f) => f.state.kind === "pending")
        .map((f) => f.args[0] as { taskId: Id<"tasks">; fireAt: number; date: string })
        .sort((a, b) => a.fireAt - b.fireAt),
    );
  const rings = async () => (await pending()).map((j) => new Date(j.fireAt).toISOString());
  return { t, alice, pending, rings };
}

describe("a task with only a due date", () => {
  test("rings before it's due, keeps no day and says when it's due", async () => {
    const { t, alice, pending, rings } = await setup();
    const id = await alice.mutation(api.tasks.addText, {
      text: "Essay due mon 5pm remind 1 day before",
    });
    const task = await alice.query(api.views.task, { id });
    expect([task?.date, task?.deadline, task?.dueTime]).toEqual([undefined, "2026-10-19", 1020]);
    expect(await rings()).toEqual(["2026-10-18T17:00:00.000Z"]);
    expect(await t.query(internal.reminders.payload, (await pending())[0]!)).toMatchObject({
      title: "Essay",
      body: "Due tomorrow, 17:00",
    });
  });

  test("with no due time counts back from 09:00, and a day reminder from the due day", async () => {
    const { t, alice, pending, rings } = await setup();
    await alice.mutation(api.tasks.add, {
      title: "Pay the fee",
      deadline: "2026-10-16",
      reminders: [
        { kind: "before", minutes: 60 },
        { kind: "day", offset: -2, time: 1200 },
      ],
    });
    expect(await rings()).toEqual(["2026-10-14T20:00:00.000Z", "2026-10-16T08:00:00.000Z"]);
    const bodies = [];
    for (const job of await pending()) bodies.push((await t.query(internal.reminders.payload, job))?.body);
    expect(bodies).toEqual(["Due Fri 16 Oct", "Due today"]);
  });

  test("moves its reminder when the due date or time changes, and drops it with the due date", async () => {
    const { alice, rings } = await setup();
    // As the editor does it: the due date is there, then a reminder is switched on.
    const id = await alice.mutation(api.tasks.add, {
      title: "Lab report",
      deadline: "2026-10-16",
      dueTime: 1020,
    });
    expect(await rings()).toEqual([]);
    await alice.mutation(api.tasks.update, { id, reminders: [{ kind: "before", minutes: 1440 }] });
    expect(await rings()).toEqual(["2026-10-15T17:00:00.000Z"]);
    await alice.mutation(api.tasks.update, { id, deadline: "2026-10-20" });
    expect(await rings()).toEqual(["2026-10-19T17:00:00.000Z"]);
    await alice.mutation(api.tasks.update, { id, dueTime: null });
    expect(await rings()).toEqual(["2026-10-19T09:00:00.000Z"]);
    // Planned for a day, it rings before that instead.
    await alice.mutation(api.tasks.move, { ids: [id], date: "2026-10-17", time: 600 });
    expect(await rings()).toEqual(["2026-10-16T10:00:00.000Z"]);
    await alice.mutation(api.tasks.move, { ids: [id], date: null, time: null });
    expect(await rings()).toEqual(["2026-10-19T09:00:00.000Z"]);
    await alice.mutation(api.tasks.update, { id, deadline: null });
    expect(await rings()).toEqual([]);
  });

  test("rings at the same clock time after moving to another time zone", async () => {
    const { t, alice, rings } = await setup();
    await alice.mutation(api.tasks.addText, { text: "Essay due fri 17:00 remind 1h before" });
    expect(await rings()).toEqual(["2026-10-16T16:00:00.000Z"]);
    // Kolkata is UTC+5:30, so 16:00 there is 10:30 UTC.
    await alice.mutation(api.account.ensureProfile, { timeZone: "Asia/Kolkata" });
    vi.advanceTimersToNextTimer();
    await t.finishInProgressScheduledFunctions();
    expect(await rings()).toEqual(["2026-10-16T10:30:00.000Z"]);
  });

  test("still shows where a due date does: the Inbox, its day's deadlines, and Today when it's due", async () => {
    const { alice } = await setup();
    await alice.mutation(api.tasks.addText, { text: "Essay due fri 5pm remind 1 day before" });
    const now = await alice.query(api.views.today, { today: TODAY });
    expect([...now.scheduled, ...now.anytime, ...now.due]).toEqual([]);
    const inbox = await alice.query(api.views.inbox, { today: TODAY });
    expect(inbox.tasks.map((x) => x.title)).toEqual(["Essay"]);
    const week = await alice.query(api.views.week, { start: "2026-10-12", today: TODAY });
    expect(week.days.filter((d) => d.deadlines.length).map((d) => [d.date, d.deadlines[0]!.title])).toEqual([
      ["2026-10-16", "Essay"],
    ]);
    const friday = await alice.query(api.views.today, { today: "2026-10-16" });
    expect(friday.due.map((x) => x.title)).toEqual(["Essay"]);
  });
});

describe("the today a sentence was typed on", () => {
  const dateOf = async (alice: Awaited<ReturnType<typeof setup>>["alice"], text: string, today?: string) => {
    const id = await alice.mutation(api.tasks.addText, { text, ...(today ? { today } : {}) });
    return (await alice.query(api.views.task, { id }))?.date;
  };

  test("is the device's, when another device put the profile in a zone that's already tomorrow", async () => {
    // 12:00 UTC on the 13th is 01:00 on the 14th in Auckland and 08:00 on the 13th in New York.
    const { alice } = await setup("Pacific/Auckland");
    expect(await dateOf(alice, "Call bank 5pm", TODAY)).toBe("2026-10-13");
    expect(await dateOf(alice, "Tidy desk tomorrow", TODAY)).toBe("2026-10-14");
  });

  test("is the profile's for an app that doesn't send one, or sends one more than a day out", async () => {
    const { alice } = await setup("Pacific/Auckland");
    expect(await dateOf(alice, "Call bank 5pm")).toBe("2026-10-14");
    expect(await dateOf(alice, "Call bank 5pm", "2026-10-12")).toBe("2026-10-14");
    expect(await dateOf(alice, "Call bank 5pm", "2031-01-01")).toBe("2026-10-14");
  });

  test("has to be a date", async () => {
    const { alice } = await setup();
    await expect(
      alice.mutation(api.tasks.addText, { text: "Call bank 5pm", today: "2026-02-31" }),
    ).rejects.toThrow("Send today as YYYY-MM-DD.");
  });
});

test("closing the day leaves a birthday on its day and moves other repeats", async () => {
  const { alice } = await setup();
  await alice.mutation(api.tasks.addText, { text: "Mum's birthday 13 oct every year" });
  await alice.mutation(api.tasks.addText, { text: "Laundry today every week" });
  const moved = await alice.mutation(api.tasks.closeDay, { today: TODAY });
  expect(moved.map((m) => m.title)).toEqual(["Laundry"]);
  const day = await alice.query(api.views.today, { today: TODAY });
  expect(day.anytime.map((x) => x.title)).toEqual(["Mum's birthday"]);
});
