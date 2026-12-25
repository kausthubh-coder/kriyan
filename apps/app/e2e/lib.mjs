// Shared helpers for driving the web app with Playwright: launch, sign in as a Clerk test
// account (code 424242 on the dev instance), and screenshot at phone and desktop widths.

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { launchBrowser } from "../../../scripts/browser.mjs";

const root = new URL("../../../", import.meta.url);
const ports = existsSync(new URL(".env.ports", root))
  ? readFileSync(new URL(".env.ports", root), "utf8")
  : "";
export const PORT = process.env.PORT_APP ?? /PORT_APP=(\d+)/.exec(ports)?.[1] ?? "8081";
// KRIYAN_APP_URL points the scripts at a deployed app, e.g. https://app.kriyan.app.
export const BASE = process.env.KRIYAN_APP_URL ?? `http://localhost:${PORT}`;
export const ARTIFACTS = new URL(".artifacts/app/", root);
mkdirSync(ARTIFACTS, { recursive: true });
export const artifact = (name) => new URL(name, ARTIFACTS).pathname.replace(/^\/([A-Z]:)/, "$1");

export const EMAIL = process.env.KRIYAN_TEST_EMAIL ?? "kriyan.app.qa+clerk_test@example.com";
export const PASSWORD = process.env.KRIYAN_TEST_PASSWORD ?? "Calm-planner-2026!";

export async function launch() {
  const browser = await launchBrowser();
  browser.on("context", (ctx) => ctx.on("page", watch));
  return browser;
}

const STATE = artifact("auth-state.json");

/**
 * A context that is signed in: reuses the saved session, or signs in (or up) through the UI.
 * `colorScheme` is "light" (default) or "dark"; SCHEME=dark sets it for every script.
 */
export async function signedInContext(
  browser,
  viewport = { width: 1440, height: 900 },
  colorScheme = process.env.SCHEME ?? "light",
) {
  if (existsSync(STATE)) {
    const ctx = await browser.newContext({
      viewport,
      storageState: STATE,
      reducedMotion: "reduce",
      colorScheme,
    });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/today`);
    // Wait for whichever comes first: a signed-in Clerk user (design v5 has no navigation bar on
    // phones to wait for) or the sign-in form.
    const ok = await Promise.race([
      page.waitForFunction(() => Boolean(window.Clerk?.user), undefined, { timeout: 60000 }).then(() => true),
      page
        .getByRole("button", { name: /^(Sign in|Continue with Google|Plan my first day)$/ })
        .first()
        .waitFor({ timeout: 60000 })
        .then(() => false),
    ]).catch(() => false);
    await page.close();
    if (ok) return ctx;
    await ctx.close();
  }
  const ctx = await browser.newContext({ viewport, reducedMotion: "reduce", colorScheme });
  const page = await ctx.newPage();
  await signIn(page);
  await ctx.storageState({ path: STATE });
  await page.close();
  return ctx;
}

export async function signIn(page) {
  page.setDefaultTimeout(120000);
  await page.goto(`${BASE}/sign-in`);
  await page.getByRole("textbox", { name: "Email" }).fill(EMAIL);
  // Sign-in leads with an email code; the password form is one quiet link away.
  await page.getByRole("button", { name: "Use a password instead" }).click();
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const outcome = await Promise.race([
    page.waitForURL((u) => !u.pathname.startsWith("/sign-in"), { timeout: 15000 }).then(() => "in"),
    page
      .getByRole("alert")
      .waitFor({ timeout: 15000 })
      .then(() => "error"),
    page
      .getByLabel("Code from the email")
      .waitFor({ timeout: 15000 })
      .then(() => "code"),
  ]);
  if (outcome === "in") return;
  if (outcome === "code") {
    // A new browser counts as a new device: confirm it with the test code.
    await page.getByLabel("Code from the email").fill("424242");
    await page.getByRole("button", { name: "Verify" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/sign-in"), { timeout: 30000 });
    return;
  }
  console.log(`sign-in said: ${await page.getByRole("alert").innerText()}`);
  // No account yet: create it, then verify with the test code.
  await page.getByRole("button", { name: "Create an account" }).click();
  await page.getByRole("textbox", { name: "Email" }).fill(EMAIL);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Code from the email").fill("424242", { timeout: 20000 });
  await page.getByRole("button", { name: "Verify" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/sign-in"), { timeout: 20000 });
}

// What each page still waits for. A fixed pause is either too short on a busy machine or wasted.
const traffic = new WeakMap();

/** Follows a page's requests and its Convex socket, so `settle` knows when every answer is in. */
function watch(page) {
  const t = { requests: new Set(), sockets: new Set(), last: Date.now() };
  traffic.set(page, t);
  const touch = () => (t.last = Date.now());
  page.on("request", (r) => {
    // A new document drops whatever the old one was waiting for.
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) t.requests.clear();
    t.requests.add(r);
    touch();
  });
  const done = (r) => (t.requests.delete(r), touch());
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  page.on("websocket", (ws) => {
    if (!/\/api\/[^/]+\/sync$/.test(new URL(ws.url()).pathname)) return;
    const socket = { querySet: 0, identity: 0, seen: { querySet: 0, identity: 0 }, calls: new Set() };
    let chunks = [];
    t.sockets.add(socket);
    ws.on("framesent", ({ payload }) => {
      const m = JSON.parse(String(payload));
      if (m.type === "ModifyQuerySet") socket.querySet = m.newVersion;
      else if (m.type === "Authenticate") socket.identity = m.baseVersion + 1;
      else if (m.type === "Mutation" || m.type === "Action") socket.calls.add(m.requestId);
      touch();
    });
    ws.on("framereceived", ({ payload }) => {
      let m = JSON.parse(String(payload));
      if (m.type === "Ping") return;
      if (m.type === "TransitionChunk") {
        chunks.push(m.chunk);
        if (chunks.length < m.totalParts) return;
        m = JSON.parse(chunks.join(""));
        chunks = [];
      }
      if (m.type === "Transition") socket.seen = m.endVersion;
      else if (m.requestId !== undefined) socket.calls.delete(m.requestId);
      touch();
    });
    ws.on("close", () => (t.sockets.delete(socket), touch()));
  });
}

const answered = (t) =>
  !t.requests.size &&
  [...t.sockets].every(
    (s) => !s.calls.size && s.seen.querySet >= s.querySet && s.seen.identity >= s.identity,
  );

const QUIET = 200;

/**
 * Waits until the screen is final: it shows something, no skeleton is left, the fonts are in, every
 * request and Convex query has its answer, and then nothing changes for 200 ms. After 20 seconds it
 * gives up waiting for quiet, as a page that polls or is offline never gets there.
 */
export async function settle(page) {
  const t = traffic.get(page);
  await page.waitForLoadState(t ? "load" : "networkidle").catch(() => undefined);
  await page.waitForFunction(() => document.body.innerText.trim().length > 0, null, { timeout: 60000 });
  const until = Date.now() + 20000;
  while (Date.now() < until) {
    const pending = t && (!answered(t) || Date.now() - t.last < QUIET);
    if (!pending && (await still(page))) {
      if (!t || (answered(t) && Date.now() - t.last >= QUIET)) return;
    }
    await page.waitForTimeout(25);
  }
}

/** True when the page has its fonts, shows no skeleton and its DOM stays untouched for 200 ms. */
function still(page) {
  return page
    .evaluate(async (quiet) => {
      await document.fonts.ready;
      if (document.querySelector('[data-testid="skeleton"]')) return false;
      return new Promise((resolve) => {
        const finish = (ok) => (clearTimeout(timer), observer.disconnect(), resolve(ok));
        const observer = new MutationObserver(() => finish(false));
        const timer = setTimeout(() => finish(true), quiet);
        observer.observe(document, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
        });
      });
    }, QUIET)
    .catch(() => false); // the page navigated under us
}

/** How many pages a script checks at once: half the cores, 2 to 6. PAGES=1 goes one at a time. */
const PAGES = Number(process.env.PAGES) || Math.min(6, Math.max(2, availableParallelism() >> 1));

/**
 * Runs `job` on every item, a few at a time, and returns the results in the items' order. `report`
 * gets each result as soon as it and all before it are in, so the output reads the same every run.
 */
export async function inParallel(items, job, report = () => undefined) {
  const results = [];
  let next = 0;
  let reported = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = { value: await job(items[i]) };
      while (results[reported]) report(results[reported++].value);
    }
  };
  await Promise.all(Array.from({ length: PAGES }, worker));
  return results.map((r) => r.value);
}
