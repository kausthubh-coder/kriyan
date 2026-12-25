// Starts this checkout's own Convex backend (watching for changes), the app on the web and the
// site, on the ports in .env.ports. Name servers to start only those:
//   bun run dev                # all three
//   bun run dev convex app     # no site, which takes about 0.9 GB once it has served a page
// Ready when the log shows "Convex functions ready", the app's "Waiting on
// http://localhost:<PORT_APP>" and the site's "Ready". Ctrl+C or killing this process stops them all.
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { CONVEX_ENV, PORTS_FILE, PORT_KEYS, isLocal, readEnv, root, samePath } from "./checkout.mjs";

const SERVERS = ["convex", "app", "site"];
const named = process.argv.slice(2);
const unknown = named.filter((name) => !SERVERS.includes(name));
if (unknown.length) {
  console.error(`No server called ${unknown.join(", ")}. Pick from: ${SERVERS.join(", ")}.`);
  process.exit(1);
}
const wanted = named.length ? SERVERS.filter((name) => named.includes(name)) : SERVERS;

const ports = readEnv(PORTS_FILE);
const backend = readEnv(CONVEX_ENV);
if (!ports || !samePath(ports.PORTS_FOR ?? "", root) || !PORT_KEYS.every((k) => ports[k])) {
  console.error(`${PORTS_FILE} is missing or was written for another checkout: run \`bun run setup\`.`);
  process.exit(1);
}
// Only a local backend is safe to push to on every save; never the shared dev or production.
if (!isLocal(backend?.CONVEX_DEPLOYMENT)) {
  console.error(
    `${CONVEX_ENV} points at ${backend?.CONVEX_DEPLOYMENT ?? "nothing"}: run \`bun run setup\` to give this checkout its own backend.`,
  );
  process.exit(1);
}
const urls = {
  convex: `backend ${backend.CONVEX_URL}`,
  app: `app http://localhost:${ports.PORT_APP}`,
  site: `site http://localhost:${ports.PORT_SITE}`,
};
console.log(`kriyan dev: ${wanted.map((name) => urls[name]).join(", ")}`);

const convexBin = join(
  dirname(createRequire(join(root, "packages", "convex", "package.json")).resolve("convex/package.json")),
  "bin",
  "main.js",
);
const run = (name, cwd, command, args) => {
  const child = spawn(command, args, {
    cwd: join(root, cwd),
    stdio: "pipe",
    shell: command === "bun" && process.platform === "win32",
    // Elsewhere each child leads its own process group, so stopping the group stops its children too.
    detached: process.platform !== "win32",
  });
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (d) => process.stdout.write(d.toString().replace(/^/gm, `[${name}] `)));
  child.on("exit", (code) => console.log(`[${name}] exited with ${code}`));
  return child;
};

const start = {
  convex: () =>
    run("convex", "packages/convex", process.execPath, [
      convexBin,
      "dev",
      "--local-cloud-port",
      ports.PORT_CONVEX,
      "--local-site-port",
      ports.PORT_CONVEX_SITE,
    ]),
  app: () => run("app", "apps/app", "bun", ["x", "expo", "start", "--web", "--port", ports.PORT_APP]),
  site: () => run("site", "apps/site", "bun", ["x", "next", "dev", "--port", ports.PORT_SITE]),
};
const children = wanted.map((name) => start[name]());

// A plain kill leaves each child's own children (Metro, next-server, the backend binary) running:
// kill each tree on Windows, each process group elsewhere.
const stop = () => {
  for (const child of children) {
    if (child.exitCode !== null || !child.pid) continue;
    if (process.platform === "win32")
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {} // the group is already gone
    }
  }
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

// `bun run` passes on Ctrl+C and a plain kill, but a hard kill (an agent's time limit) takes only
// bun, and the servers would run on with nobody left to stop them. So stop when bun is gone.
if (process.env.npm_lifecycle_event === "dev") {
  const launcher = process.ppid;
  setInterval(() => {
    if (process.ppid !== launcher) stop();
  }, 2000).unref();
}
