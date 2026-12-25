/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

// Convex bills every function a reminder runs, so these pin which ones run as well as what's sent.

// web-push is replaced whole, so the suite never loads its Node-only crypto and nothing is sent.
const webPushMock = vi.hoisted(() => ({ setVapidDetails: vi.fn(), sendNotification: vi.fn() }));
vi.mock("web-push", () => ({ default: webPushMock }));

const modules = import.meta.glob("./**/*.ts");
const ALICE = {
  tokenIdentifier: "https://clerk.test|user_alice",
  subject: "user_alice",
  issuer: "https://clerk.test",
};
const PHONE = "ExponentPushToken[phone]";
const TABLET = "ExponentPushToken[tablet]";
const LAPTOP = "https://fcm.googleapis.com/fcm/send/laptop";
const DESKTOP = "https://fcm.googleapis.com/fcm/send/desktop";
const KEYS = {
  p256dh: "BLc4xRzKlKORKWlbdgFaBrrPK3ydWAHo4M0gs0i1oEKgPpWC5cW8OCzVrOQRv-1npXRWk8udnW3oYhIO4475rds",
  auth: "5I2Bu2oKdyy9CwL8QVF0NQ",
};
const VAPID = {
  VAPID_PUBLIC_KEY: "public",
  VAPID_PRIVATE_KEY: "private",
  VAPID_SUBJECT: "mailto:test@kriyan.app",
};
const THURSDAY = Date.parse("2026-10-15T08:50:00Z");
const NEXT_TUESDAY = Date.parse("2026-10-20T08:50:00Z");

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const expoSays = (...data: unknown[]) =>
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ data }), { status: 200 }));

beforeEach(() => {
  vi.useFakeTimers();
  // Tuesday 13 October 2026, 12:00 UTC.
  vi.setSystemTime(new Date("2026-10-13T12:00:00Z"));
  Object.assign(process.env, VAPID);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  expoSays({ status: "ok" });
  webPushMock.sendNotification.mockReset();
  webPushMock.sendNotification.mockResolvedValue({ statusCode: 201, body: "", headers: {} });
});
afterEach(() => {
  for (const name of Object.keys(VAPID)) delete process.env[name];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function setup() {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity(ALICE);
  await alice.mutation(api.account.ensureProfile, { timeZone: "UTC" });
  return { t, alice };
}
type Kriyan = Awaited<ReturnType<typeof setup>>;

const addPhone = ({ alice }: Kriyan, token = PHONE) =>
  alice.mutation(api.account.registerPush, { token, platform: "android" });
const addBrowser = ({ alice }: Kriyan, endpoint = LAPTOP) =>
  alice.mutation(api.account.registerWebPush, { endpoint, ...KEYS });
/** Tuesdays and Thursdays at 09:00. Today's is over, so Thursday's rings next, at 08:50. */
const addLecture = ({ alice }: Kriyan) =>
  alice.mutation(api.tasks.add, {
    title: "Calculus lecture",
    date: "2026-10-13",
    time: 540,
    length: 90,
    event: true,
    repeat: { freq: "week", interval: 1, weekdays: [1, 3] },
  });

/** Moves the clock to `at` and lets everything due by then finish, but nothing later. */
async function ringAt({ t }: Kriyan, at: number) {
  vi.advanceTimersByTime(at - Date.now());
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
}

/** Every scheduled function so far: its name, when it was set for and how it ended. */
const runs = ({ t }: Kriyan) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).map((f) => [
      f.name,
      new Date(f.scheduledTime).toISOString(),
      f.state.kind,
    ]),
  );
const jobs = ({ t }: Kriyan) =>
  t.run(async (ctx) => (await ctx.db.query("reminderJobs").collect()).map((j) => j.fireAt));
const phones = ({ t }: Kriyan) =>
  t.run(async (ctx) => (await ctx.db.query("pushTokens").collect()).map((r) => r.token));
const browsers = ({ t }: Kriyan) =>
  t.run(async (ctx) => (await ctx.db.query("webPushSubscriptions").collect()).map((r) => r.endpoint));

const expoPush = (to: string, taskId: Id<"tasks">) => ({
  to,
  title: "Calculus lecture",
  body: "Today at 09:00",
  sound: "default",
  channelId: "reminders",
  priority: "high",
  data: { taskId },
});
const sentToExpo = () =>
  fetchMock.mock.calls.map(([url, init]) => [url, init.method, init.headers, JSON.parse(String(init.body))]);
const EXPO = [
  "https://exp.host/--/api/v2/push/send",
  "POST",
  { "content-type": "application/json", accept: "application/json" },
] as const;

const RANG = ["reminders:due", "2026-10-15T08:50:00.000Z", "success"];
const SENT = ["reminders:send", "2026-10-15T08:50:00.000Z", "success"];
const NEXT = ["reminders:due", "2026-10-20T08:50:00.000Z", "pending"];

test("with no device one function runs, nothing is sent and the next lecture still gets its reminder", async () => {
  const k = await setup();
  await addLecture(k);
  await ringAt(k, THURSDAY);
  expect(await runs(k)).toEqual([RANG, NEXT]);
  expect(await jobs(k)).toEqual([NEXT_TUESDAY]);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(webPushMock.sendNotification).not.toHaveBeenCalled();
});

test("a phone gets one push from one more function", async () => {
  const k = await setup();
  await addPhone(k);
  const id = await addLecture(k);
  await ringAt(k, THURSDAY);
  expect(sentToExpo()).toEqual([[...EXPO, [expoPush(PHONE, id)]]]);
  expect(webPushMock.sendNotification).not.toHaveBeenCalled();
  expect(await runs(k)).toEqual([RANG, NEXT, SENT]);
  expect(await jobs(k)).toEqual([NEXT_TUESDAY]);
  expect(await phones(k)).toEqual([PHONE]);
});

test("a browser gets the same reminder", async () => {
  const k = await setup();
  await addBrowser(k);
  const id = await addLecture(k);
  await ringAt(k, THURSDAY);
  expect(webPushMock.sendNotification.mock.calls).toEqual([
    [
      { endpoint: LAPTOP, keys: KEYS },
      JSON.stringify({
        title: "Calculus lecture",
        body: "Today at 09:00",
        taskId: id,
        tag: `${id}:${THURSDAY}`,
      }),
      { TTL: 14400, urgency: "high" },
    ],
  ]);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(await browsers(k)).toEqual([LAPTOP]);
  expect(await jobs(k)).toEqual([NEXT_TUESDAY]);
});

test("only the phone and the browser that are gone are removed", async () => {
  const k = await setup();
  await addPhone(k);
  await addPhone(k, TABLET);
  await addBrowser(k);
  await addBrowser(k, DESKTOP);
  await addLecture(k);
  expoSays({ status: "error", details: { error: "DeviceNotRegistered" } }, { status: "ok" });
  webPushMock.sendNotification.mockImplementation(async (to: { endpoint: string }) => {
    if (to.endpoint === LAPTOP) throw Object.assign(new Error("gone"), { statusCode: 410 });
  });
  await ringAt(k, THURSDAY);
  expect(await phones(k)).toEqual([TABLET]);
  expect(await browsers(k)).toEqual([DESKTOP]);
  expect(await jobs(k)).toEqual([NEXT_TUESDAY]);
});

test("when Expo can't be reached the browser still rings and the next lecture keeps its reminder", async () => {
  const k = await setup();
  await addPhone(k);
  await addBrowser(k);
  await addLecture(k);
  fetchMock.mockRejectedValue(new Error("network down"));
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  await ringAt(k, THURSDAY);
  expect(logged.mock.calls).toEqual([["Expo push failed: network down"]]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(webPushMock.sendNotification).toHaveBeenCalledTimes(1);
  expect(await phones(k)).toEqual([PHONE]);
  expect(await runs(k)).toEqual([RANG, NEXT, SENT]);
  expect(await jobs(k)).toEqual([NEXT_TUESDAY]);
});

test("the first of two reminders leaves the second one waiting", async () => {
  const k = await setup();
  await addPhone(k);
  await k.alice.mutation(api.tasks.addText, {
    text: "Call Mum today 18:00 remind 10m before and 1h before",
  });
  await ringAt(k, Date.parse("2026-10-13T17:00:00Z"));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(await jobs(k)).toEqual([Date.parse("2026-10-13T17:50:00Z")]);
  await k.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(await jobs(k)).toEqual([]);
  expect((await runs(k)).map(([name, , state]) => `${name} ${state}`).sort()).toEqual([
    "reminders:due success",
    "reminders:due success",
    "reminders:send success",
    "reminders:send success",
  ]);
});

test.each(["doneAt", "deletedAt"] as const)("a task with %s set sends nothing", async (field) => {
  const k = await setup();
  await addPhone(k);
  await addBrowser(k);
  const id = await addLecture(k);
  // Set directly, so the job is still there when it comes due.
  await k.t.run((ctx) => ctx.db.patch(id, { [field]: Date.now() }));
  await k.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await runs(k)).toEqual([RANG]);
  expect(await jobs(k)).toEqual([]);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(webPushMock.sendNotification).not.toHaveBeenCalled();
});

test("a job scheduled before this change, pointing at fire, still sends, cleans up and hands over", async () => {
  const k = await setup();
  await addPhone(k);
  await addPhone(k, TABLET);
  await addBrowser(k);
  const id = await addLecture(k);
  await k.t.run(async (ctx) => {
    const row = (await ctx.db.query("reminderJobs").unique())!;
    await ctx.scheduler.cancel(row.jobId);
    const jobId = await ctx.scheduler.runAt(THURSDAY, internal.reminders.fire, {
      taskId: id,
      fireAt: THURSDAY,
      date: "2026-10-15",
    });
    await ctx.db.patch(row._id, { jobId });
  });
  expoSays({ status: "ok" }, { status: "error", details: { error: "DeviceNotRegistered" } });
  webPushMock.sendNotification.mockRejectedValue(Object.assign(new Error("gone"), { statusCode: 410 }));
  await ringAt(k, THURSDAY);
  expect(sentToExpo()).toEqual([[...EXPO, [expoPush(PHONE, id), expoPush(TABLET, id)]]]);
  expect(webPushMock.sendNotification).toHaveBeenCalledTimes(1);
  expect(await phones(k)).toEqual([PHONE]);
  expect(await browsers(k)).toEqual([]);
  expect(await runs(k)).toEqual([
    ["reminders:due", "2026-10-15T08:50:00.000Z", "canceled"],
    ["reminders:fire", "2026-10-15T08:50:00.000Z", "success"],
    NEXT,
  ]);
  expect(await jobs(k)).toEqual([NEXT_TUESDAY]);
});
