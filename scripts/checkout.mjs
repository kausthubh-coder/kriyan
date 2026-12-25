// What setup, doctor and dev share: where this checkout is, its env files, its ports and its backend.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const APP_ENV = "apps/app/.env.local";
export const SITE_ENV = "apps/site/.env.local";
export const CONVEX_ENV = "packages/convex/.env.local";
export const PORTS_FILE = ".env.ports";
export const PORT_KEYS = ["PORT_APP", "PORT_SITE", "PORT_CONVEX", "PORT_CONVEX_SITE"];
/** The Convex dev deployment every checkout used to share. Nothing pushes to it now. */
export const SHARED_DEV = "dev:wry-parrot-108";

export const git = (...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

/** The main checkout (the folder that owns .git). Agents never edit it. */
export const mainCheckout = () => dirname(resolve(root, git("rev-parse", "--git-common-dir")));

/** Every other checkout of this repo, from `git worktree list`. */
export const otherCheckouts = () =>
  git("worktree", "list", "--porcelain")
    .split(/\r?\n/)
    .filter((l) => l.startsWith("worktree "))
    .map((l) => resolve(l.slice("worktree ".length)))
    .filter((dir) => samePath(dir, root) === false);

export const samePath = (a, b) => resolve(a).toLowerCase() === resolve(b).toLowerCase();

/** KEY=value lines of an env file as an object, or null when the file is missing. */
export function readEnv(file, dir = root) {
  const path = join(dir, file);
  return existsSync(path) ? parseEnv(readFileSync(path, "utf8")) : null;
}

const parseEnv = (text) =>
  Object.fromEntries(
    text
      .split(/\r?\n/)
      .filter((l) => /^[A-Z0-9_]+=/.test(l))
      .map((l) => [
        l.slice(0, l.indexOf("=")),
        l
          .slice(l.indexOf("=") + 1)
          .replace(/\s+#.*$/, "")
          .trim(),
      ]),
  );

/** A local backend lives in packages/convex/.convex/local and belongs to this checkout alone. */
export const isLocal = (deployment) => /^(anonymous|local):/.test(deployment ?? "");

/** Runs the Convex CLI in packages/convex, without a shell. Returns spawnSync's result. */
export function convex(args, options = {}) {
  const pkg = createRequire(join(root, "packages", "convex", "package.json")).resolve("convex/package.json");
  return spawnSync(process.execPath, [join(dirname(pkg), "bin", "main.js"), ...args], {
    cwd: join(root, "packages", "convex"),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
}

/**
 * The env vars on this checkout's backend as an object, or null when they can't be read. Callers must
 * never print the values. A running backend answers in milliseconds; the CLI takes seconds a call,
 * so it's only for a stopped backend, which it starts for the question.
 */
export async function backendEnv() {
  const running = await runningBackendEnv();
  if (running) return running;
  const listed = convex(["env", "list"], { timeout: 60_000 });
  if (listed.status !== 0) return null;
  return parseEnv(listed.stdout);
}

async function runningBackendEnv() {
  const url = readEnv(CONVEX_ENV)?.CONVEX_URL;
  const config = join(root, "packages", "convex", ".convex", "local", "default", "config.json");
  if (!url || !existsSync(config)) return null;
  // The query `convex env list` runs.
  const body = { path: "_system/cli/queryEnvironmentVariables", format: "json", args: {} };
  try {
    const res = await fetch(`${url}/api/query`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Convex ${JSON.parse(readFileSync(config, "utf8")).adminKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    const { status, value } = await res.json();
    return status === "success" ? Object.fromEntries(value.map((v) => [v.name, v.value])) : null;
  } catch {
    return null; // stopped, or a version that answers differently: the CLI knows
  }
}

/** A cloud session (Claude Code on the web, Codex Cloud): a bare Linux clone with no dev env store. */
export const inCloud =
  process.env.CLAUDE_CODE_REMOTE === "true" || Boolean(process.env.CODEX_CI) || process.env.CLOUD === "1";

/**
 * Env vars a cloud environment can set when there's no dev env store, by the file they go into, with
 * what each one unlocks. All are dev values; setup refuses production ones. Names only, never values.
 */
export const CLOUD_ENV = [
  {
    name: "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY",
    file: APP_ENV,
    unlocks: "the web app and sign-in as the test account (dev Clerk instance, pk_test_)",
  },
  {
    name: "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
    file: SITE_ENV,
    unlocks: "the site's MCP sign-in metadata; defaults to EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY",
  },
  {
    name: "CLERK_SECRET_KEY",
    file: SITE_ENV,
    unlocks: "MCP OAuth sign-in on the site (dev instance, sk_test_)",
  },
];

/** The issuer setup gives the local backend when no Clerk key is known, so functions still push. */
export const PLACEHOLDER_ISSUER = "https://clerk.invalid";
