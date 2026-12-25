/// <reference types="vite/client" />
import type { FunctionArgs } from "convex/server";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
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
// Tuesday 13 October 2026.
const TODAY = "2026-10-13";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-13T12:00:00Z"));
});
afterEach(() => vi.useRealTimers());

/** A plan with every kind of task the Inbox treats differently. */
async function setup() {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity(ALICE);
  await alice.mutation(api.account.ensureProfile, { timeZone: "UTC" });
  const space = (name: string, parentId?: FunctionArgs<typeof api.organize.addSpace>["parentId"]) =>
    alice.mutation(api.organize.addSpace, { name, color: "green", ...(parentId ? { parentId } : {}) });
  const school = await space("School");
  const calculus = await space("Calculus", school);
  const life = await space("Life");
  const archived = await space("Old job");

  const add = (title: string, rest: Omit<FunctionArgs<typeof api.tasks.add>, "title"> = {}) =>
    alice.mutation(api.tasks.add, { title, ...rest });
  // Agents only propose tasks with a day, but the person can take the day off one afterwards.
  const suggest = async (title: string, rest: Omit<FunctionArgs<typeof api.tasks.add>, "title"> = {}) => {
    const id = await add(title, rest);
    await t.run((ctx) => ctx.db.patch(id, { proposedBy: "Claude" }));
  };

  // No day and no space: always in the Inbox (5).
  await add("Look into internships");
  await add("Open day", { event: true });
  await suggest("Try the climbing gym");
  await add("Return the library book", { deadline: "2026-09-01" });
  await add("Renew passport", { deadline: "2026-12-01" });

  // No day, in a space: only once the deadline is missed and past the window.
  await add("Someday reading", { spaceId: school });
  await add("Problem set 3", { spaceId: calculus, deadline: "2026-10-08" });
  await add("Workshop 7", { spaceId: calculus, deadline: "2026-10-05" });
  await add("Problem set 4", { spaceId: calculus, deadline: TODAY });
  await add("Guest lecture", { spaceId: calculus, deadline: "2026-09-01", event: true });
  await suggest("Redo the first quiz", { spaceId: calculus, deadline: "2026-09-01" });

  // Planned for an earlier day, on each side of each window's edge.
  await add("Call the bank", { date: "2026-10-12" });
  await add("Water the plants", { date: "2026-10-06", spaceId: life });
  await add("Submit advising form", { date: "2026-10-05" });
  await add("Fix the bike", { date: "2026-10-05", deadline: "2026-09-01", spaceId: life });
  await add("Book a dentist", { date: "2026-09-12" });
  await add("Sort photos", { date: "2026-09-11" });
  await add("Concert", { date: "2026-09-11", event: true, spaceId: life });
  await suggest("Plan the trip", { date: "2026-09-11" });
  await add("Clean the flat", {
    date: "2026-09-08",
    spaceId: life,
    repeat: { freq: "week", interval: 1, weekdays: [1] },
  });
  await add("Hand over the docs", { date: "2026-09-11", spaceId: archived });
  await alice.mutation(api.organize.archiveSpace, { id: archived });

  // Today, later, finished and deleted: never.
  await add("Read 7.4", { date: TODAY });
  await add("Pack", { date: "2026-10-14" });
  await alice.mutation(api.tasks.complete, { id: await add("Old quiz", { date: "2026-09-11" }) });
  await alice.mutation(api.tasks.complete, { id: await add("Done idea") });
  await alice.mutation(api.tasks.remove, { id: await add("Dropped idea") });
  await alice.mutation(api.tasks.remove, { id: await add("Dropped plan", { date: "2026-09-11" }) });

  return { t, alice, school, calculus, life };
}

describe("navigation badges", () => {
  test("counts each space with the ones inside it, and the Inbox for each earlier window", async () => {
    const { alice, school, calculus, life } = await setup();
    const spaces = [
      { spaceId: school, open: 4 },
      { spaceId: calculus, open: 3 },
      { spaceId: life, open: 3 },
    ];
    // Unset is a week.
    expect(await alice.query(api.navigation.badges, { today: TODAY })).toEqual({ spaces, inbox: 13 });
    for (const [earlierWindow, inbox] of [
      ["none", 16],
      ["week", 13],
      ["month", 9],
      ["all", 5],
    ] as const) {
      await alice.mutation(api.account.updateProfile, { earlierWindow });
      expect(await alice.query(api.navigation.badges, { today: TODAY }), earlierWindow).toEqual({
        spaces,
        inbox,
      });
    }
  });

  test("the Inbox number is what the Inbox lists, and the spaces are navigation.counts, on any day", async () => {
    const { alice } = await setup();
    for (const earlierWindow of ["none", "week", "month", "all"] as const) {
      await alice.mutation(api.account.updateProfile, { earlierWindow });
      for (const today of ["2026-09-01", "2026-09-12", "2026-10-06", TODAY, "2026-10-14", "2026-12-25"]) {
        const view = await alice.query(api.views.inbox, { today });
        expect(await alice.query(api.navigation.badges, { today }), `${earlierWindow} ${today}`).toEqual({
          spaces: await alice.query(api.navigation.counts, {}),
          inbox: view.tasks.length + view.older.length,
        });
      }
    }
  });

  test("another person's spaces and tasks never count", async () => {
    const { t } = await setup();
    const bob = t.withIdentity(BOB);
    await bob.mutation(api.account.ensureProfile, { timeZone: "UTC" });
    expect(await bob.query(api.navigation.badges, { today: TODAY })).toEqual({ spaces: [], inbox: 0 });
    await bob.mutation(api.tasks.add, { title: "Bob's idea" });
    expect(await bob.query(api.navigation.badges, { today: TODAY })).toEqual({ spaces: [], inbox: 1 });
  });

  test("refuses someone signed out, and a today that isn't a date", async () => {
    const { t, alice } = await setup();
    await expect(t.query(api.navigation.badges, { today: TODAY })).rejects.toThrow("Sign in to continue.");
    for (const today of ["", "tomorrow", "2026-02-30"])
      await expect(alice.query(api.navigation.badges, { today })).rejects.toThrow(
        "The date must look like 2026-10-13.",
      );
  });
});
