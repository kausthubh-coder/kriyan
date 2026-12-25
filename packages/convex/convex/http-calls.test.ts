/// <reference types="vite/client" />
// What an agent API request costs in database calls, and that saving them changed no answer.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import * as agentModule from "./agent";
import * as httpModule from "./http";
import schema from "./schema";

const webPushMock = vi.hoisted(() => ({ setVapidDetails: vi.fn(), sendNotification: vi.fn() }));
vi.mock("web-push", () => ({ default: webPushMock }));

const modules = import.meta.glob("./**/*.ts");
const ALICE = {
  tokenIdentifier: "https://clerk.test|user_alice",
  subject: "user_alice",
  issuer: "https://clerk.test",
};
const SECRET = "s".repeat(64);
const START = Date.parse("2026-10-13T10:30:00Z");
const MINUTE = 60_000;
const REVOKED = {
  error: "That token doesn't work: it may have been revoked or mistyped. Create a new one in Settings.",
};

/** Every query and mutation a request ran, by name, in order. */
let calls: string[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  // Tuesday 13 October in UTC, already 00:30 on Wednesday 14 October in Kiritimati.
  vi.setSystemTime(START);
  calls = [];
  // convex-test runs a function through its `_handler`, so wrapping those counts the calls.
  for (const module of [httpModule, agentModule])
    for (const [name, fn] of Object.entries(module)) {
      if (!("_handler" in fn)) continue;
      const registered = fn as unknown as { _handler: (...args: unknown[]) => unknown };
      const run = registered._handler;
      vi.spyOn(registered, "_handler").mockImplementation((...args) => {
        calls.push(name);
        return run(...args);
      });
    }
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function setup() {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity(ALICE);
  await alice.mutation(api.account.ensureProfile, { timeZone: "Pacific/Kiritimati" });
  await alice.mutation(api.tasks.addText, { text: "Lab 13 Oct 15:00" });
  await alice.mutation(api.tasks.addText, { text: "Lecture 14 Oct 15:00" });
  const { id, token } = await alice.mutation(api.account.createToken, { name: "Laptop CLI" });
  const post = async (op: string, headers: Record<string, string>, body: unknown = {}) => {
    calls = [];
    const res = await t.fetch(`/api/v1/${op}`, { method: "POST", headers, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as unknown };
  };
  const call = (op: string, body?: unknown) => post(op, { authorization: `Bearer ${token}` }, body);
  const lastUsedAt = async () => (await alice.query(api.account.tokens, {}))[0]!.lastUsedAt;
  return { t, alice, id, post, call, lastUsedAt };
}

const scheduled = (body: unknown) =>
  (body as { result: { scheduled: { title: string }[] } }).result.scheduled.map((x) => x.title);

describe("agent API calls", () => {
  test("a read answers for the person's own day, in two calls once the token was used", async () => {
    const { call } = await setup();
    const first = await call("get_today");
    expect(first.status).toBe(200);
    expect(scheduled(first.body)).toEqual(["Lecture"]);
    expect(calls).toEqual(["tokenOwner", "touchToken", "get_today"]);
    const second = await call("get_today");
    expect(second).toEqual(first);
    expect(calls).toEqual(["tokenOwner", "get_today"]);
  });

  test("a write works, in two calls once the token was used", async () => {
    const { t, call } = await setup();
    expect((await call("add_space", { name: "School" })).status).toBe(200);
    expect(calls).toEqual(["tokenOwner", "touchToken", "add_space"]);
    expect((await call("add_space", { name: "Home" })).status).toBe(200);
    expect(calls).toEqual(["tokenOwner", "add_space"]);
    const spaces = await t.run((ctx) => ctx.db.query("spaces").collect());
    expect(spaces.map((s) => [s.name, s.ownerId])).toEqual([
      ["School", ALICE.tokenIdentifier],
      ["Home", ALICE.tokenIdentifier],
    ]);
  });

  test("a token's last use is noted at first, then again only after an hour", async () => {
    const { call, lastUsedAt } = await setup();
    expect(await lastUsedAt()).toBeNull();
    await call("get_today");
    expect(await lastUsedAt()).toBe(START);
    vi.setSystemTime(START + 60 * MINUTE);
    await call("get_today");
    expect(await lastUsedAt()).toBe(START);
    vi.setSystemTime(START + 60 * MINUTE + 1);
    await call("get_today");
    expect(await lastUsedAt()).toBe(START + 60 * MINUTE + 1);
    expect(calls).toEqual(["tokenOwner", "touchToken", "get_today"]);
  });

  test("a revoked token stops working at once", async () => {
    const { alice, id, call } = await setup();
    expect((await call("get_today")).status).toBe(200);
    await alice.mutation(api.account.revokeToken, { id });
    expect(await call("get_today")).toEqual({ status: 401, body: REVOKED });
    expect(await call("add_space", { name: "School" })).toEqual({ status: 401, body: REVOKED });
    expect(calls).toEqual(["tokenOwner"]);
  });

  test("a wrong token and a missing one get their own messages", async () => {
    const { post } = await setup();
    expect(await post("get_today", { authorization: "Bearer kriyan_wrong" })).toEqual({
      status: 401,
      body: REVOKED,
    });
    expect(await post("get_today", { authorization: "Bearer wrong" })).toEqual({
      status: 401,
      body: REVOKED,
    });
    expect(await post("get_today", {})).toEqual({
      status: 401,
      body: {
        error: "Send a personal access token: Authorization: Bearer kriyan_... Create one in Settings.",
      },
    });
    expect(calls).toEqual([]);
  });

  test("the service secret still reads in the person's time zone", async () => {
    const { post, lastUsedAt } = await setup();
    vi.stubEnv("KRIYAN_SERVICE_SECRET", SECRET);
    vi.stubEnv("CLERK_JWT_ISSUER_DOMAIN", ALICE.issuer);
    const site = { authorization: `Bearer ${SECRET}`, "x-kriyan-user": ALICE.subject };
    const day = await post("get_today", site);
    expect(day.status).toBe(200);
    expect(scheduled(day.body)).toEqual(["Lecture"]);
    expect(calls).toEqual(["timeZone", "get_today"]);
    expect((await post("add_space", site, { name: "School" })).status).toBe(200);
    expect(calls).toEqual(["add_space"]);
    expect(await lastUsedAt()).toBeNull();
  });

  test("a profile that can't be read fails a read with the JSON error, and not a write", async () => {
    const { t, call } = await setup();
    vi.spyOn(console, "error").mockImplementation(() => {});
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...profile } = (await ctx.db.query("profiles").first())!;
      await ctx.db.insert("profiles", profile);
    });
    expect(await call("get_today")).toEqual({
      status: 500,
      body: { error: "Something failed on our side. Try again; if it keeps failing, report it." },
    });
    expect((await call("add_space", { name: "School" })).status).toBe(200);
  });
});
