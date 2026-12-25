// The full check: format, tokens, then types, lint and tests for every package.
//   bun run check          # skips a package's step when the files it reads haven't changed since it passed
//   bun run check --all    # runs everything; CI always does
// Passes are remembered in ~/.cache/kriyan/check, so another worktree with the same files skips too.
// Every step runs even after one fails, so one run shows every failure.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { git, root } from "./checkout.mjs";

const all = process.argv.includes("--all") || Boolean(process.env.CI);
const AT_ONCE = 3; // the app's types and lint each hold 600 to 700 MB
const KEEP_DAYS = 30;
const passes = join(homedir(), ".cache", "kriyan", "check");
const STEPS = ["typecheck", "lint", "test"];
// Files every step depends on: installed versions, shared compiler options, and this script.
const SHARED = ["bun.lock", "bunfig.toml", "package.json", "tsconfig.base.json", "scripts"];

const packages = ["apps", "packages"].flatMap((group) =>
  readdirSync(join(root, group))
    .filter((name) => existsSync(join(root, group, name, "package.json")))
    .map((name) => {
      const dir = `${group}/${name}`;
      return { dir, manifest: JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")) };
    }),
);

/** The folders of a package and of every workspace package it uses, directly or through another. */
function foldersOf(pkg, seen = new Set()) {
  if (seen.has(pkg.dir)) return seen;
  seen.add(pkg.dir);
  const uses = { ...pkg.manifest.dependencies, ...pkg.manifest.devDependencies };
  for (const other of packages) if (uses[other.manifest.name]) foldersOf(other, seen);
  return seen;
}

const versions = `${process.version} ${spawnSync("bun", ["--version"], { encoding: "utf8" }).stdout}`;
/** A hash of the content of every tracked or new file under these paths. */
function hashOf(paths) {
  const files = git("ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...paths);
  const hash = createHash("sha256").update(versions);
  for (const file of [...new Set(files.split("\0"))].filter(Boolean).sort()) {
    const path = join(root, file);
    hash.update(`\0${file}\0`).update(existsSync(path) ? readFileSync(path) : "deleted");
  }
  return hash.digest("hex");
}

const run = (args, cwd = root) =>
  new Promise((done) => {
    const started = Date.now();
    const child = spawn("bun", ["run", ...args], { cwd, shell: process.platform === "win32" });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (d) => (output += d));
    child.on("close", (code) => done({ code, output, seconds: ((Date.now() - started) / 1000).toFixed(1) }));
  });

const failed = [];
const report = (name, { code, output, seconds }) => {
  console.log(`${code === 0 ? "ok  " : "FAIL"}  ${name} (${seconds} s)`);
  if (code === 0) return;
  failed.push(name);
  console.log(output.trimEnd());
};

mkdirSync(passes, { recursive: true });
for (const file of readdirSync(passes))
  if (Date.now() - statSync(join(passes, file)).mtimeMs > KEEP_DAYS * 86_400_000)
    unlinkSync(join(passes, file));

report("format", await run(["format:check"]));
report("tokens", await run(["tokens", "--check"]));

const queue = packages.flatMap((pkg) => {
  const paths = [...foldersOf(pkg), ...SHARED];
  const hash = hashOf(paths);
  return STEPS.filter((step) => pkg.manifest.scripts?.[step]).map((step) => ({
    name: `${pkg.dir} ${step}`,
    step,
    cwd: join(root, pkg.dir),
    pass: join(passes, `${pkg.dir.replace("/", "-")}-${step}-${hash}`),
    // A file saved while the step ran may not be what it checked, so that pass isn't kept.
    unchanged: () => hashOf(paths) === hash,
  }));
});
const worker = async () => {
  for (let job = queue.shift(); job; job = queue.shift()) {
    if (!all && existsSync(job.pass)) {
      console.log(`same  ${job.name}: passed before with these exact files`);
      continue;
    }
    const result = await run([job.step], job.cwd);
    report(job.name, result);
    if (result.code === 0 && job.unchanged()) writeFileSync(job.pass, "");
  }
};
await Promise.all(Array.from({ length: AT_ONCE }, worker));

if (failed.length) console.log(`\n${failed.length} failed: ${failed.join(", ")}`);
process.exit(failed.length ? 1 : 0);
