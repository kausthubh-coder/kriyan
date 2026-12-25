/// <reference types="vite/client" />
// Today reads a routine's history only as far back as its streak goes. The answer must be the one
// a read of everything gives, so the streaks here end on, before and after each window's edge
// (14, 42, 98 and 210 days back).
import { addDays, weekday } from "@kriyan/core/dates";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { routineViews } from "./model/routines";
import schema from "./schema";

const webPushMock = vi.hoisted(() => ({ setVapidDetails: vi.fn(), sendNotification: vi.fn() }));
vi.mock("web-push", () => ({ default: webPushMock }));

const modules = import.meta.glob("./**/*.ts");
const ALICE = {
  tokenIdentifier: "https://clerk.test|user_alice",
  subject: "user_alice",
  issuer: "https://clerk.test",
};
// Tuesday 13 October 2026.
const TODAY = "2026-10-13";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-13T12:00:00Z"));
});
afterEach(() => vi.useRealTimers());

async function setup() {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity(ALICE);
  await alice.mutation(api.account.ensureProfile, { timeZone: "UTC" });
  const ownerId = await t.run(async (ctx) => (await ctx.db.query("profiles").first())!.ownerId);
  /** Ticks parts on days given as days back from today. */
  const tick = (routineId: Id<"routines">, daysBack: number[], indexes: number[]) =>
    t.run(async (ctx) => {
      for (const back of daysBack)
        for (const index of indexes)
          await ctx.db.insert("routineTicks", { ownerId, routineId, date: addDays(TODAY, -back), index });
    });
  const check = (habitId: Id<"habits">, daysBack: number[]) =>
    t.run(async (ctx) => {
      for (const back of daysBack)
        await ctx.db.insert("habitChecks", { ownerId, habitId, date: addDays(TODAY, -back) });
    });
  const routine = (
    title: string,
    time: number,
    parts: { title: string; habitId?: Id<"habits">; weekdays?: number[] }[],
  ) => alice.mutation(api.routines.add, { title, time, parts });
  const habit = (title: string) => alice.mutation(api.organize.addHabit, { title, target: 7 });
  const today = async () => (await alice.query(api.views.today, { today: TODAY })).routines;
  /** Each routine as [streak, done, which parts are done]. */
  const read = async () => (await today()).map((r) => [r.streak, r.done, r.parts.map((p) => p.done)]);
  return { t, alice, ownerId, tick, check, routine, habit, read };
}

/** Every number from `from` to `to`, both included. */
const span = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

const TEETH_AND_SHOWER = [{ title: "Brush teeth" }, { title: "Shower" }];

describe("a routine's streak, read only as far back as it goes", () => {
  test("a streak of 3 ends at the missed day, whatever came before it", async () => {
    const { tick, routine, read } = await setup();
    const id = await routine("Morning routine", 420, TEETH_AND_SHOWER);
    await tick(id, [1, 2, 3, ...span(5, 120)], [0, 1]);
    // One of the two parts on the 4th day back isn't enough.
    await tick(id, [4], [0]);
    expect(await read()).toEqual([[3, false, [false, false]]]);
    // Today half done still adds nothing; all done adds a day.
    await tick(id, [0], [1]);
    expect(await read()).toEqual([[3, false, [false, true]]]);
    await tick(id, [0], [0]);
    expect(await read()).toEqual([[4, true, [true, true]]]);
  });

  test.each([13, 14, 15, 40, 41, 42, 43, 97, 98, 99, 100, 209, 210, 211, 365, 366])(
    "a streak of %i days is counted in full",
    async (days) => {
      const { tick, routine, read } = await setup();
      const id = await routine("Morning routine", 420, TEETH_AND_SHOWER);
      await tick(id, span(1, days), [0, 1]);
      // Older days don't join across the missed one.
      await tick(id, span(days + 2, days + 20), [0, 1]);
      expect(await read()).toEqual([[days, false, [false, false]]]);
      await tick(id, [0], [0, 1]);
      expect(await read()).toEqual([[days + 1, true, [true, true]]]);
    },
  );

  test("a streak stops counting 366 days back, plus today", async () => {
    const { tick, routine, read } = await setup();
    const id = await routine("Morning routine", 420, [{ title: "Brush teeth" }]);
    await tick(id, span(1, 400), [0]);
    expect(await read()).toEqual([[366, false, [false]]]);
    await tick(id, [0], [0]);
    expect(await read()).toEqual([[367, true, [true]]]);
  });

  test("days with no part neither count nor break the streak", async () => {
    const { tick, routine, read } = await setup();
    // Tuesdays and Thursdays. The Tuesdays are 7, 14, 21... days back, the Thursdays 5, 12, 19...
    const id = await routine("Gym", 1080, [{ title: "Lift", weekdays: [1, 3] }]);
    const days = span(1, 366).filter((back) => [1, 3].includes(weekday(addDays(TODAY, -back))));
    expect(days.slice(0, 5)).toEqual([5, 7, 12, 14, 19]);
    await tick(id, days.slice(0, 30), [0]);
    await tick(id, days.slice(31), [0]);
    expect(await read()).toEqual([[30, false, [false]]]);
    // The missed Thursday is done after all, so the streak runs to the end of the year.
    await tick(id, [days[30]!], [0]);
    expect(await read()).toEqual([[days.length, false, [false]]]);
  });

  test("only the parts that run on a day decide it", async () => {
    const { tick, routine, read } = await setup();
    const id = await routine("Morning routine", 420, [
      { title: "Brush teeth" },
      { title: "Gym", weekdays: [0, 2, 4, 5] },
    ]);
    await tick(id, span(1, 60), [0]);
    // Yesterday was a Monday with the gym missed.
    expect(await read()).toEqual([[0, false, [false]]]);
    // Every gym day but the Saturday 45 days back.
    const gym = span(1, 60).filter((back) => [0, 2, 4, 5].includes(weekday(addDays(TODAY, -back))));
    expect(gym).toContain(45);
    await tick(
      id,
      gym.filter((back) => back !== 45),
      [1],
    );
    expect(await read()).toEqual([[44, false, [false]]]);
  });

  test("a part done by checking its habit counts, with no tick at all", async () => {
    const { check, routine, habit, read } = await setup();
    const meditate = await habit("Meditate");
    await routine("Calm", 420, [{ title: "Meditate", habitId: meditate }]);
    await check(meditate, span(1, 120));
    expect(await read()).toEqual([[120, false, [false]]]);
    await check(meditate, [0]);
    expect(await read()).toEqual([[121, true, [true]]]);
  });

  test("ticks and habit checks make up a streak together, across windows", async () => {
    const { tick, check, routine, habit, read } = await setup();
    const [meditate, journal] = [await habit("Meditate"), await habit("Journal")];
    const id = await routine("Morning routine", 420, [
      { title: "Brush teeth" },
      { title: "Meditate", habitId: meditate },
      { title: "Journal", habitId: journal },
    ]);
    await tick(id, span(0, 150), [0]);
    // Meditate was ticked in the routine lately and only checked on the habit before that.
    await tick(id, span(0, 20), [1]);
    await check(meditate, span(21, 150));
    // Journal the other way round, and missed 111 days back.
    await check(journal, span(0, 50));
    await tick(id, [...span(51, 110), ...span(112, 150)], [2]);
    expect(await read()).toEqual([[111, true, [true, true, true]]]);
  });

  test("two routines keep their own streaks", async () => {
    const { tick, check, routine, habit, read } = await setup();
    const read10 = await habit("Read");
    const morning = await routine("Morning routine", 420, TEETH_AND_SHOWER);
    const night = await routine("Night routine", 1320, [
      { title: "Read", habitId: read10 },
      { title: "Lights out" },
    ]);
    await tick(morning, span(1, 5), [0, 1]);
    await tick(night, span(0, 70), [1]);
    await check(read10, span(0, 70));
    expect(await read()).toEqual([
      [5, false, [false, false]],
      [71, true, [true, true]],
    ]);
  });

  test("30 parts ticked every day are never cut off", async () => {
    const { tick, routine, read } = await setup();
    const id = await routine(
      "Everything",
      420,
      span(1, 30).map((n) => ({ title: `Part ${n}` })),
    );
    await tick(id, span(0, 50), span(0, 29));
    expect(await read()).toEqual([[51, true, span(0, 29).map(() => true)]]);
  });

  test("a year of history costs a short streak only its first 14 days", async () => {
    const { t, ownerId, tick, check, routine, habit } = await setup();
    const meditate = await habit("Meditate");
    const id = await routine("Morning routine", 420, [
      { title: "Brush teeth" },
      { title: "Meditate", habitId: meditate },
    ]);
    // Four days back is missed; everything else in the year was done.
    const done = span(0, 366).filter((back) => back !== 4);
    await tick(id, done, [0, 1]);
    await check(meditate, done);
    const documents = await t.run(async (ctx) => {
      const [view] = await routineViews(ctx, ownerId, TODAY, () => null);
      expect(view!.streak).toBe(4);
      return (await ctx.meta.getTransactionMetrics()).documentsRead.used;
    });
    // The routine, then two ticks and one check on each of the 14 done days from today to 14 days back.
    expect(documents).toBe(1 + 14 * 3);
  });
});

/** Small seeded generator (mulberry32), so a failure repeats. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("random histories give the answer a read of everything gives", async () => {
  const next = random(20261013);
  const upTo = (n: number) => Math.floor(next() * n);
  const streaks: number[] = [];
  for (let run = 0; run < 150; run++) {
    const { t, ownerId, routine, habit, read } = await setup();
    const expected: unknown[] = [];
    for (const [title, time] of [
      ["Morning routine", 420],
      ["Night routine", 1320],
    ] as const) {
      const parts: { title: string; habitId?: Id<"habits">; weekdays?: number[] }[] = [];
      const count = 1 + upTo(4);
      for (let i = 0; i < count; i++) {
        const weekdays = span(0, 6).filter(() => next() < 0.5);
        parts.push({
          title: `Part ${i}`,
          ...(next() < 0.5 ? { habitId: await habit(`${title} ${i}`) } : {}),
          ...(next() < 0.5 && weekdays.length > 0 ? { weekdays } : {}),
        });
      }
      const routineId = await routine(title, time, parts);
      // Done without a miss for a while, then patchy; the first miss lands anywhere in the year.
      const solid = next() < 0.3 ? upTo(400) : upTo(60);
      const history = { ticks: new Set<string>(), checks: new Set<string>() };
      const runsOn = (part: (typeof parts)[number], day: string) =>
        !part.weekdays || part.weekdays.includes(weekday(day));
      for (let back = -3; back <= solid + 30; back++) {
        const day = addDays(TODAY, -back);
        parts.forEach((part, index) => {
          if (!runsOn(part, day)) return;
          if (!(back >= 1 && back <= solid) && next() < 0.4) return;
          const how = part.habitId ? upTo(3) : 0;
          if (how !== 1) history.ticks.add(`${day}#${index}`);
          if (how !== 0) history.checks.add(`${day}#${index}`);
        });
      }
      await t.run(async (ctx) => {
        for (const key of history.ticks) {
          const [date, index] = key.split("#") as [string, string];
          await ctx.db.insert("routineTicks", { ownerId, routineId, date, index: Number(index) });
        }
        for (const key of history.checks) {
          const [date, index] = key.split("#") as [string, string];
          await ctx.db.insert("habitChecks", { ownerId, habitId: parts[Number(index)]!.habitId!, date });
        }
      });

      // The plain reference: each day judged from the whole history.
      const doneParts = (day: string) =>
        parts.flatMap((part, index) =>
          runsOn(part, day)
            ? [history.ticks.has(`${day}#${index}`) || history.checks.has(`${day}#${index}`)]
            : [],
        );
      const today = doneParts(TODAY);
      if (today.length === 0) continue;
      const past = span(1, 366)
        .map((back) => doneParts(addDays(TODAY, -back)))
        .filter((day) => day.length > 0);
      const miss = past.findIndex((day) => day.includes(false));
      const done = !today.includes(false);
      const streak = (miss === -1 ? past.length : miss) + (done ? 1 : 0);
      expected.push([streak, done, today]);
      streaks.push(streak);
    }
    expect(await read(), `run ${run}`).toEqual(expected);
  }
  // The histories reach every window, or the comparison proves little.
  for (const [low, high] of [
    [0, 14],
    [15, 42],
    [43, 98],
    [99, 210],
    [211, 367],
  ] as const)
    expect(streaks.some((s) => s >= low && s <= high)).toBe(true);
}, 60_000);
