/// <reference types="vite/client" />
// One day of a repeating task moved, skipped or ticked on its own, as the app, Android 3.1 (which
// never says which day it means) and agents do it.

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { addDays } from "@kriyan/core/dates";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const ALICE = {
  tokenIdentifier: "https://clerk.test|user_alice",
  subject: "user_alice",
  issuer: "https://clerk.test",
};
/** Thursday 24 December 2026. */
const TODAY = "2026-12-24";
const weekly = { freq: "week" as const, interval: 1, weekdays: [3 as const] };
const daily = { freq: "day" as const, interval: 1 };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-24T12:00:00Z"));
});
afterEach(() => vi.useRealTimers());

async function setup() {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity(ALICE);
  await alice.mutation(api.account.ensureProfile, { timeZone: "UTC" });
  /** The days it's on, with "done" and the time, as Upcoming reads them. */
  const days = async (title: string, start = "2026-12-01", end = "2027-01-14") => {
    const range = await t.query(internal.agent.get_range, {
      ownerId: ALICE.tokenIdentifier,
      today: TODAY,
      start,
      end,
    });
    return range.days.flatMap((d) =>
      [...d.scheduled, ...d.anytime]
        .filter((x) => x.title === title)
        .map((x) => `${d.date.slice(5)}${x.done ? " done" : ""}`),
    );
  };
  const doc = (id: Id<"tasks">) => t.run(async (ctx) => (await ctx.db.get(id))!);
  const jobs = () =>
    t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect())
        .filter((f) => f.state.kind === "pending")
        .map((f) => new Date((f.args[0] as { fireAt: number }).fireAt).toISOString()),
    );
  const lecture = () =>
    alice.mutation(api.tasks.add, {
      title: "Lecture",
      date: "2026-12-03",
      time: 1140,
      length: 75,
      event: true,
      repeat: weekly,
      reminders: [{ kind: "before", minutes: 10 }],
    });
  const token = async () => {
    const { token } = await alice.mutation(api.account.createToken, { name: "Codex" });
    return async (op: string, body: unknown) => {
      const res = await t.fetch(`/api/v1/${op}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const reply = (await res.json()) as { result?: any; error?: string };
      return reply.error ?? reply.result;
    };
  };
  return { t, alice, days, doc, jobs, lecture, token };
}

const LECTURES = ["12-03", "12-10", "12-17", "12-24", "12-31", "01-07", "01-14"];

describe("moving one day of a series", () => {
  test("the class on 31 Dec moves to 2 Jan and every other one stays", async () => {
    const { alice, days, doc, lecture } = await setup();
    const id = await lecture();
    const before = await doc(id);
    expect(await days("Lecture")).toEqual(LECTURES);
    const undo = await alice.mutation(api.tasks.move, { ids: [id], date: "2027-01-02", on: "2026-12-31" });
    expect(await days("Lecture")).toEqual(["12-03", "12-10", "12-17", "12-24", "01-02", "01-07", "01-14"]);
    expect((await alice.query(api.views.today, { today: TODAY })).scheduled.map((x) => x.title)).toEqual([
      "Lecture",
    ]);
    await alice.mutation(api.tasks.undoDays, { tasks: undo });
    expect(await doc(id)).toEqual(before);
  });

  test("the editor's Day does the same, with the day the person opened", async () => {
    const { alice, days, lecture } = await setup();
    const id = await lecture();
    await alice.mutation(api.tasks.update, { id, date: "2027-01-02", on: "2026-12-31" });
    expect(await days("Lecture")).toEqual(["12-03", "12-10", "12-17", "12-24", "01-02", "01-07", "01-14"]);
  });

  test("Tomorrow on next week's laundry leaves this week's", async () => {
    const { alice, days } = await setup();
    const id = await alice.mutation(api.tasks.add, { title: "Laundry", date: TODAY, repeat: weekly });
    await alice.mutation(api.tasks.move, { ids: [id], date: "2027-01-01", on: "2026-12-31" });
    expect(await days("Laundry")).toEqual(["12-24", "01-01", "01-07", "01-14"]);
  });

  test("a day the task isn't on any more is refused, and nothing changes", async () => {
    const { alice, days, lecture } = await setup();
    const id = await lecture();
    await alice.mutation(api.tasks.move, { ids: [id], date: "2027-01-02", on: "2026-12-31" });
    await expect(
      alice.mutation(api.tasks.move, { ids: [id], date: "2027-01-03", on: "2026-12-31" }),
    ).rejects.toThrow("Lecture isn't on Thu 31 Dec any more, so it wasn't moved.");
    expect(await days("Lecture")).toEqual(["12-03", "12-10", "12-17", "12-24", "01-02", "01-07", "01-14"]);
  });

  test("dragged to another time, only that day changes; the time field changes them all", async () => {
    const { alice, lecture } = await setup();
    const id = await lecture();
    const times = async () =>
      Promise.all(
        [TODAY, "2026-12-31"].map(
          async (today) => (await alice.query(api.views.today, { today })).scheduled[0]?.time,
        ),
      );
    await alice.mutation(api.tasks.move, { ids: [id], date: TODAY, time: 900, on: TODAY });
    expect(await times()).toEqual([900, 1140]);
    expect((await alice.query(api.views.task, { id, on: TODAY }))?.time).toBe(900);
    expect((await alice.query(api.views.task, { id, on: "2026-12-31" }))?.time).toBe(1140);
    await alice.mutation(api.tasks.update, { id, time: 600 });
    expect(await times()).toEqual([600, 600]);
  });

  test("a new rule starts clean, and saving the same one keeps the moved day", async () => {
    const { alice, days, doc, lecture } = await setup();
    const id = await lecture();
    await alice.mutation(api.tasks.move, { ids: [id], date: "2027-01-02", on: "2026-12-31" });
    await alice.mutation(api.tasks.update, { id, repeat: weekly });
    expect((await doc(id)).exceptions).toEqual([{ on: "2026-12-31", to: "2027-01-02" }]);
    await alice.mutation(api.tasks.update, {
      id,
      repeat: { ...weekly, end: { kind: "on", date: "2027-01-10" } },
    });
    expect((await doc(id)).exceptions).toBeUndefined();
    expect(await days("Lecture")).toEqual(["12-03", "12-10", "12-17", "12-24", "12-31", "01-07"]);
  });

  test("a space's page lists the moved day", async () => {
    const { alice } = await setup();
    const spaceId = await alice.mutation(api.organize.addSpace, { name: "School" });
    const id = await alice.mutation(api.tasks.add, {
      title: "Laundry",
      date: TODAY,
      repeat: weekly,
      spaceId,
    });
    await alice.mutation(api.tasks.move, { ids: [id], date: "2027-01-02", on: "2026-12-31" });
    const listed = await alice.query(api.navigation.spaceDays, { id: spaceId, today: TODAY });
    expect(listed.map((d) => d.date)).toEqual([TODAY, "2027-01-02", "2027-01-07"]);
  });
});

describe("skipping", () => {
  test("Skip once takes the class the person opened, though it has met for weeks", async () => {
    const { alice, days, doc, lecture } = await setup();
    const id = await lecture();
    const before = await doc(id);
    const skipped = await alice.mutation(api.tasks.skip, { id, on: TODAY });
    expect([skipped.date, skipped.next]).toEqual([TODAY, "2026-12-31"]);
    expect(await days("Lecture")).toEqual(["12-03", "12-10", "12-17", "12-31", "01-07", "01-14"]);
    expect((await alice.query(api.views.today, { today: TODAY })).scheduled).toEqual([]);
    await expect(alice.mutation(api.tasks.skip, { id, on: TODAY })).rejects.toThrow("nothing was skipped");
    await alice.mutation(api.tasks.undoDays, { tasks: [{ _id: id, undo: skipped.undo! }] });
    expect(await doc(id)).toEqual(before);
  });

  test("a skipped class doesn't ring; the next one does", async () => {
    const { alice, jobs, lecture } = await setup();
    const id = await lecture();
    expect(await jobs()).toEqual(["2026-12-24T18:50:00.000Z"]);
    await alice.mutation(api.tasks.skip, { id, on: TODAY });
    expect(await jobs()).toEqual(["2026-12-31T18:50:00.000Z"]);
  });
});

describe("one done on another day than its usual one", () => {
  // These send no `on`, as Android 3.1 and the CLI do.
  test("Friday's laundry done on Thursday comes back next Friday, not tomorrow", async () => {
    const { alice, days } = await setup();
    const id = await alice.mutation(api.tasks.add, {
      title: "Laundry",
      date: "2026-12-25",
      repeat: { ...weekly, weekdays: [4] },
    });
    await alice.mutation(api.tasks.move, { ids: [id], date: TODAY });
    expect(await days("Laundry")).toEqual(["12-24", "01-01", "01-08"]);
    const done = await alice.mutation(api.tasks.complete, { id, date: TODAY });
    expect(done).toMatchObject({ date: TODAY, next: "2027-01-01", finished: false });
    expect(await days("Laundry")).toEqual(["12-24 done", "01-01", "01-08"]);
    await alice.mutation(api.tasks.undoComplete, { id, completion: done });
    expect(await days("Laundry")).toEqual(["12-24", "01-01", "01-08"]);
  });

  test("for 3 times is three ticks", async () => {
    const { alice } = await setup();
    const id = await alice.mutation(api.tasks.add, {
      title: "Course",
      date: "2026-12-25",
      repeat: { freq: "week", interval: 1, end: { kind: "count", count: 3 } },
    });
    await alice.mutation(api.tasks.move, { ids: [id], date: TODAY });
    const ticked: (string | null)[] = [];
    for (;;) {
      const { date, finished } = await alice.mutation(api.tasks.complete, { id });
      ticked.push(date);
      if (finished) break;
    }
    expect(ticked).toEqual([TODAY, "2027-01-01", "2027-01-08"]);
  });

  test("a class moved a day earlier rings once, for the day it's on", async () => {
    const { t, alice, jobs } = await setup();
    const id = await alice.mutation(api.tasks.add, {
      title: "Lab",
      date: "2026-12-25",
      time: 1080,
      event: true,
      repeat: { ...weekly, weekdays: [4] },
      reminders: [{ kind: "before", minutes: 10 }],
    });
    await alice.mutation(api.tasks.move, { ids: [id], date: TODAY });
    expect(await jobs()).toEqual(["2026-12-24T17:50:00.000Z"]);
    vi.advanceTimersToNextTimer();
    await t.finishInProgressScheduledFunctions();
    expect(await jobs()).toEqual(["2027-01-01T17:50:00.000Z"]);
  });

  test("a day moved with its own time rings then and says so, and keeps that time once done", async () => {
    const { t, alice, jobs } = await setup();
    const id = await alice.mutation(api.tasks.add, {
      title: "Run",
      date: TODAY,
      time: 1080,
      repeat: daily,
      reminders: [{ kind: "before", minutes: 10 }],
    });
    await alice.mutation(api.tasks.move, { ids: [id], date: TODAY, time: 1200, on: TODAY });
    expect(await jobs()).toEqual(["2026-12-24T19:50:00.000Z"]);
    const payload = await t.query(internal.reminders.payload, {
      taskId: id,
      fireAt: Date.parse("2026-12-24T19:50:00Z"),
      date: TODAY,
    });
    expect(payload?.body).toBe("Starts at 20:00");
    await alice.mutation(api.tasks.complete, { id, date: TODAY });
    const day = await alice.query(api.views.today, { today: TODAY });
    expect(day.scheduled.map((x) => [x.done, x.time])).toEqual([[true, 1200]]);
    expect(await jobs()).toEqual(["2026-12-25T17:50:00.000Z"]);
  });
});

describe("ticking today while yesterday's is still open", () => {
  async function vitamins() {
    const ctx = await setup();
    const id = await ctx.alice.mutation(api.tasks.add, {
      title: "Vitamins",
      date: "2026-12-23",
      time: 1200,
      repeat: daily,
    });
    const today = async () => {
      const day = await ctx.alice.query(api.views.today, { today: TODAY, now: TODAY });
      return {
        today: day.scheduled.map((x) => [x.date, x.done, x.projected]),
        earlier: day.earlier.map((x) => x.date),
      };
    };
    return { ...ctx, id, today };
  }

  test("today's is done and yesterday's stays; Undo opens today's again", async () => {
    const { alice, id, doc, today } = await vitamins();
    const before = await doc(id);
    expect(await today()).toEqual({ today: [[TODAY, false, false]], earlier: ["2026-12-23"] });
    const done = await alice.mutation(api.tasks.complete, { id, date: TODAY });
    expect(done).toMatchObject({ date: TODAY, next: "2026-12-25", finished: false });
    expect(await today()).toEqual({ today: [[TODAY, true, false]], earlier: ["2026-12-23"] });
    await expect(alice.mutation(api.tasks.complete, { id, date: TODAY })).rejects.toThrow(
      "so it wasn't ticked off again",
    );
    await alice.mutation(api.tasks.undoComplete, { id, completion: done });
    expect(await doc(id)).toEqual(before);
  });

  test("then ticking yesterday's goes on to tomorrow, and each Undo takes back its own tick", async () => {
    const { alice, id, doc, today } = await vitamins();
    const first = await alice.mutation(api.tasks.complete, { id, date: TODAY });
    const second = await alice.mutation(api.tasks.complete, { id, date: "2026-12-23" });
    expect(second.next).toBe("2026-12-25");
    expect(await doc(id)).toMatchObject({ date: "2026-12-25" });
    expect((await doc(id)).exceptions).toBeUndefined();
    await alice.mutation(api.tasks.undoComplete, { id, completion: first });
    expect(await today()).toEqual({ today: [[TODAY, false, false]], earlier: [] });
    await alice.mutation(api.tasks.undoComplete, { id, completion: second });
    expect(await today()).toEqual({ today: [[TODAY, false, false]], earlier: ["2026-12-23"] });
  });
});

describe("closing the day", () => {
  test("a daily task's day goes, a weekly one's waits tomorrow, and Undo puts both back", async () => {
    const { alice, days, doc } = await setup();
    const vitamins = await alice.mutation(api.tasks.add, { title: "Vitamins", date: TODAY, repeat: daily });
    const laundry = await alice.mutation(api.tasks.add, { title: "Laundry", date: TODAY, repeat: weekly });
    const before = [await doc(vitamins), await doc(laundry)];
    const moved = await alice.mutation(api.tasks.closeDay, { today: TODAY });
    expect((await days("Vitamins")).slice(0, 2)).toEqual(["12-25", "12-26"]);
    expect(await days("Laundry")).toEqual(["12-25", "12-31", "01-07", "01-14"]);
    await alice.mutation(api.tasks.undoDays, {
      tasks: moved.map((m) => ({ _id: m._id, undo: m.undo! })),
    });
    expect([await doc(vitamins), await doc(laundry)]).toEqual(before);
    // Android 3.1's Undo: a move back to the day and time it was given.
    for (const m of await alice.mutation(api.tasks.closeDay, { today: TODAY }))
      await alice.mutation(api.tasks.move, { ids: [m._id], date: m.date, time: m.time });
    expect([await doc(vitamins), await doc(laundry)]).toEqual(before);
  });
});

describe("tasks and ticks saved before days were kept apart", () => {
  test("a task Android 3.1 had moved keeps its days, and an old tick can be undone", async () => {
    const { t, alice, days, doc } = await setup();
    const id = await alice.mutation(api.tasks.add, { title: "Laundry", date: TODAY, repeat: weekly });
    // As stored then: only the date changed.
    await t.run((ctx) => ctx.db.patch(id, { date: "2026-12-26" }));
    expect(await days("Laundry")).toEqual(["12-26", "12-31", "01-07", "01-14"]);
    const completionId = await t.run((ctx) =>
      ctx.db.insert("completions", {
        ownerId: ALICE.tokenIdentifier,
        taskId: id,
        date: "2026-12-26",
        doneOn: TODAY,
        minutes: 0,
      }),
    );
    await t.run((ctx) => ctx.db.patch(id, { date: "2026-12-31" }));
    await alice.mutation(api.tasks.undoComplete, {
      id,
      completion: { date: "2026-12-26", completionId, finished: false, next: "2026-12-31" },
    });
    expect((await doc(id)).date).toBe("2026-12-26");
    expect(await days("Laundry")).toEqual(["12-26", "12-31", "01-07", "01-14"]);
  });

  test("Android 3.1's Skip and its Undo", async () => {
    const { alice, doc } = await setup();
    const id = await alice.mutation(api.tasks.add, {
      title: "Laundry",
      date: TODAY,
      time: 600,
      repeat: weekly,
    });
    const before = await doc(id);
    const skipped = await alice.mutation(api.tasks.skip, { id });
    expect(skipped).toEqual({ date: TODAY, next: "2026-12-31" });
    await alice.mutation(api.tasks.move, { ids: [id], date: skipped.date, time: 600 });
    expect(await doc(id)).toEqual(before);
  });
});

describe("agents", () => {
  test("an agent moves and skips the day it names, and Undo keeps what the person did since", async () => {
    const { alice, days, lecture, token } = await setup();
    const id = await lecture();
    const call = await token();
    await call("move_tasks", { taskIds: [id], date: "2027-01-02", time: 600, on: "2026-12-31" });
    await call("update_task", { taskId: id, date: "2027-01-08", on: "2027-01-07" });
    await call("skip_occurrence", { taskId: id, date: TODAY });
    expect(await days("Lecture")).toEqual(["12-03", "12-10", "12-17", "01-02", "01-08", "01-14"]);
    await alice.mutation(api.tasks.move, { ids: [id], date: "2026-12-18", on: "2026-12-17" });
    const actions = await alice.query(api.assistant.activity, { today: TODAY, days: 1 });
    expect(actions.map((a) => a.kind)).toEqual(["move", "move", "move"]);
    for (const a of actions) await alice.mutation(api.assistant.undoAction, { id: a._id });
    expect(await days("Lecture")).toEqual(["12-03", "12-10", "12-18", "12-24", "12-31", "01-07", "01-14"]);
    expect((await alice.query(api.views.task, { id, on: "2026-12-31" }))?.time).toBe(1140);
  });

  test("a batch names a day per task, and a wrong one says so", async () => {
    const { days, lecture, token } = await setup();
    const id = await lecture();
    const call = await token();
    const reply = await call("update_tasks", {
      updates: [
        { taskId: id, date: "2027-01-02", on: "2026-12-31" },
        { taskId: id, date: "2027-01-03", on: "2026-12-30" },
      ],
    });
    expect([reply.updated, reply.results[1].error]).toEqual([
      1,
      "Lecture isn't on Wed 30 Dec any more, so it wasn't moved.",
    ]);
    expect(await days("Lecture")).toEqual(["12-03", "12-10", "12-17", "12-24", "01-02", "01-07", "01-14"]);
  });

  test("undoing an agent's new rule brings back the old one's start and moved days", async () => {
    const { alice, doc, lecture, token } = await setup();
    const id = await lecture();
    await alice.mutation(api.tasks.move, { ids: [id], date: "2026-12-02", on: "2026-12-03" });
    await alice.mutation(api.tasks.move, { ids: [id], date: "2027-01-02", on: "2026-12-31" });
    const before = await doc(id);
    const call = await token();
    await call("update_task", { taskId: id, title: "Seminar", repeat: daily });
    expect((await doc(id)).exceptions).toBeUndefined();
    const [change] = await alice.query(api.assistant.activity, { today: TODAY, days: 1 });
    await alice.mutation(api.assistant.undoAction, { id: change!._id });
    expect(await doc(id)).toEqual(before);
  });

  test("the Ask tab's move to tomorrow is undone exactly", async () => {
    const { alice, doc } = await setup();
    const id = await alice.mutation(api.tasks.add, { title: "Vitamins", date: "2026-12-23", repeat: daily });
    await alice.mutation(api.tasks.complete, { id, date: addDays(TODAY, 1) });
    await alice.mutation(api.tasks.complete, { id, date: "2026-12-23" });
    const before = await doc(id);
    expect(before).toMatchObject({ date: TODAY, exceptions: [{ on: "2026-12-25", to: null }] });
    await alice.mutation(api.assistant.send, { text: "move what's left to tomorrow" });
    expect(await doc(id)).not.toEqual(before);
    const [ask] = await alice.query(api.assistant.asks, {});
    await alice.mutation(api.assistant.undoAsk, { id: ask!._id });
    expect(await doc(id)).toEqual(before);
  });
});
