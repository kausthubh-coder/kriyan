#!/usr/bin/env node
// PreToolUse hook (.claude/settings.json): refuses a command that sleeps in the foreground for more
// than a minute, and says to run the job in the background instead. Agents spent 3.8 of their 12.5
// hours of command time here in sleep calls and sleep loops (October to December 2026). Claude Code
// wakes the agent when a background command ends, so nothing needs to poll it.
//   node scripts/wait-guard.mjs --test
//
// Reads the hook payload on stdin. Exit 2 blocks the call and shows stderr to the agent.

const LIMIT = 60;

/** Quoted text and heredocs are data, not commands: `git commit -m "sleep 90"` doesn't sleep. */
const commandsOnly = (text) =>
  text
    .replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/g, "")
    .replace(/\\\n/g, " ")
    .replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, '""');

const seconds = (n, unit) => Number(n) * ({ m: 60, h: 3600 }[unit] ?? 1);
const sleeps = (text) =>
  [...text.matchAll(/(?:^|[;&|(\n]|\bdo|\bthen|\belse)\s*sleep\s+(\d+(?:\.\d+)?)([smh]?)\b/g)].reduce(
    (sum, m) => sum + seconds(m[1], m[2]),
    0,
  );

/** The seconds a command can spend asleep in the foreground: Infinity for a loop with no end in sight. */
export function secondsAsleep(command) {
  let text = commandsOnly(command);
  let total = 0;
  // The innermost loop first. `do` and `done` count only where a command starts, not as words.
  const loop =
    /\b(until|while|for)\b((?:(?!\b(?:until|while|for)\b)[\s\S])*?)[;\n]\s*do\b((?:(?![;\n]\s*do\b)[\s\S])*?)[;\n]\s*done\b/;
  for (let m; (m = loop.exec(text)); text = text.replace(m[0], "true")) {
    const each = sleeps(m[2]) + sleeps(`;${m[3]}`);
    if (!each) continue;
    const [, last] = /\bseq\s+(?:\d+\s+)?(\d+)/.exec(m[2]) ?? /\{\d+\.\.(\d+)\}/.exec(m[2]) ?? [];
    const listed = m[1] === "for" ? (m[2].split(/\bin\b/)[1] ?? "").trim().split(/\s+/).length : Infinity;
    total += each * (last ? Number(last) : listed);
  }
  return total + sleeps(text);
}

const message = (asleep) => `Blocked by wait-guard: this ${
  asleep === Infinity ? "loop can sleep for as long as its job takes" : `sleeps up to ${Math.round(asleep)} s`
} while you can do nothing else.
- Waiting for a build, test run or script: start that command itself with run_in_background. You're told the moment it ends.
- Waiting for something you didn't start: run this same loop with run_in_background, then carry on.
- Waiting for a server to come up: a loop of up to ${LIMIT} s is fine, e.g. \`for i in $(seq 1 30); do curl -sf <url> && break; sleep 1; done\`.
`;

function test() {
  const blocked = [
    "sleep 595; tail x.log",
    "cd /a && sleep 90",
    "sleep 2m",
    "until [ -s out ]; do sleep 10; done; echo ok",
    "while ! grep -q '^failed' a.log; do sleep 5; [ $SECONDS -gt 590 ] && break; done",
    "for i in $(seq 1 56); do rg -q done log && break; sleep 10; done; tail log",
    "for i in {1..40}; do\n  sleep 2\ndone",
    "sleep 40; ls; sleep 40",
  ];
  const allowed = [
    "sleep 5; tail x.log",
    "for i in $(seq 1 30); do curl -sf localhost:1 && break; sleep 1; done",
    "for f in a b c; do sleep 2; done",
    'git commit -m "sleep 595"',
    "cat > a.sh <<'E'\nsleep 900\nE\nls",
    "for i in 1 2 3; do node bench.mjs; done",
    "while read l; do echo $l; done < f",
    "rg 'sleep 90' src",
  ];
  const wrong = [
    ...blocked.filter((c) => secondsAsleep(c) <= LIMIT).map((c) => `should block: ${c}`),
    ...allowed.filter((c) => secondsAsleep(c) > LIMIT).map((c) => `should allow: ${c}`),
  ];
  console.log(wrong.length ? wrong.join("\n") : `all ${blocked.length + allowed.length} cases pass`);
  process.exit(wrong.length ? 1 : 0);
}

if (process.argv.includes("--test")) test();
else {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  let input = {};
  try {
    input = JSON.parse(raw).tool_input ?? {};
  } catch {} // not a payload we know: never stand in the way
  const asleep = input.run_in_background ? 0 : secondsAsleep(String(input.command ?? ""));
  if (asleep > LIMIT) {
    process.stderr.write(message(asleep));
    process.exit(2);
  }
}
