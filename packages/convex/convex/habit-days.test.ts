/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const webPushMock = vi.hoisted(() => ({ setVapidDetails: vi.fn(), sendNotification: vi.fn() }));
vi.mock("web-push", () => ({ default: webPushMock }));

const modules = import.meta.glob("./**/*.ts");
const ALICE = {
  tokenIdentifier: "https://clerk.test|user_alice",
  subject: "user_alice",
  issuer: "https://clerk.test",
};
const BOB = {
  tokenIdentifier: "https://clerk.test|user_bob",
  subject: "user_bob",
  issuer: "https://clerk.test",
};
// Tuesday 13 October 2026. The window's first day, 181 days earlier, is 15 April.
const TODAY = "2026-10-13";
const TOMORROW = "2026-10-14";
const FIRST_DAY = "2026-04-15";
const DAY_BEFORE_FIRST = "2026-04-14";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-13T12:00:00Z"));
});
afterEach(() => vi.useRealTimers());

async function setup() {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity(ALICE);
  await alice.mutation(api.account.ensureProfile, { timeZone: "UTC" });
  const habit = async (title: string, target: number, dates: string[]) => {
    const id = await alice.mutation(api.organize.addHabit, { title, target });
    for (const date of dates) await alice.mutation(api.organize.checkHabit, { id, done: true, date });
    return id;
  };
  // Checked out of order, so the answer's order can't come from when each was added.
  const gym = await habit("Gym", 3, [
    TODAY,
    "2026-10-12",
    TOMORROW,
    "2026-08-31",
    DAY_BEFORE_FIRST,
    FIRST_DAY,
    "2026-09-01",
  ]);
  const read = await habit("Read", 7, ["2026-10-12", "2026-04-16", "2026-07-04", DAY_BEFORE_FIRST]);
  const stretch = await habit("Stretch", 2, [DAY_BEFORE_FIRST, TOMORROW]);
  const days = (id: Id<"habits">, today = TODAY) => alice.query(api.views.habitDays, { id, today });
  return { t, alice, gym, read, stretch, days };
}

describe("a habit's checked days", () => {
  test("are its own dates from 181 days ago to today, oldest first", async () => {
    const { gym, read, stretch, days } = await setup();
    expect(await days(gym)).toEqual([FIRST_DAY, "2026-08-31", "2026-09-01", "2026-10-12", TODAY]);
    expect(await days(read)).toEqual(["2026-04-16", "2026-07-04", "2026-10-12"]);
    expect(await days(stretch)).toEqual([]);
  });

  test("move with today and follow an uncheck", async () => {
    const { alice, gym, days } = await setup();
    expect(await days(gym, TOMORROW)).toEqual(["2026-08-31", "2026-09-01", "2026-10-12", TODAY, TOMORROW]);
    await alice.mutation(api.organize.checkHabit, { id: gym, done: false, date: "2026-09-01" });
    expect(await days(gym)).toEqual([FIRST_DAY, "2026-08-31", "2026-10-12", TODAY]);
  });

  test("match the Progress view's done days for every habit, a full window included", async () => {
    const { t, alice, days } = await setup();
    const daily = await alice.mutation(api.organize.addHabit, { title: "Journal", target: 7 });
    // 184 days in a row, one past each end of the window.
    await t.run(async (ctx) => {
      for (let i = 0; i < 184; i++) {
        const date = new Date(Date.UTC(2026, 3, 14 + i)).toISOString().slice(0, 10);
        await ctx.db.insert("habitChecks", { ownerId: ALICE.tokenIdentifier, habitId: daily, date });
      }
    });
    const everyDay = await days(daily);
    expect([everyDay.length, everyDay[0], everyDay[181]]).toEqual([182, FIRST_DAY, TODAY]);
    for (const today of [TODAY, TOMORROW, "2026-09-01"]) {
      const { habits } = await alice.query(api.views.progress, { today });
      expect(habits.map((h) => h.title)).toEqual(["Gym", "Read", "Stretch", "Journal"]);
      for (const h of habits)
        expect(await days(h._id, today)).toEqual(h.days.filter((d) => d.done).map((d) => d.date));
    }
  });
});

describe("a habit with nothing to show", () => {
  test("an archived habit gives no days until it's brought back", async () => {
    const { alice, read, days } = await setup();
    await alice.mutation(api.organize.updateHabit, { id: read, archived: true });
    expect(await days(read)).toEqual([]);
    await alice.mutation(api.organize.updateHabit, { id: read, archived: false });
    expect(await days(read)).toEqual(["2026-04-16", "2026-07-04", "2026-10-12"]);
  });

  test("another person's habit gives no days", async () => {
    const { t, gym } = await setup();
    const bob = t.withIdentity(BOB);
    await bob.mutation(api.account.ensureProfile, { timeZone: "UTC" });
    expect(await bob.query(api.views.habitDays, { id: gym, today: TODAY })).toEqual([]);
  });

  test("a deleted habit gives no days, even with its checks left behind", async () => {
    const { t, gym, days } = await setup();
    await t.run((ctx) => ctx.db.delete(gym));
    expect(await days(gym)).toEqual([]);
  });
});

describe("a call that's refused", () => {
  test("signed out", async () => {
    const { t, gym } = await setup();
    await expect(t.query(api.views.habitDays, { id: gym, today: TODAY })).rejects.toThrow(
      "Sign in to continue.",
    );
  });

  test("a today that isn't a date", async () => {
    const { gym, days } = await setup();
    await expect(days(gym, "13 Oct")).rejects.toThrow("The date must look like 2026-10-13.");
  });
});
