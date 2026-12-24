// Repeat rules: one shape for every kind of repetition (classes on Tue and Thu, the last
// day of each month, the second Tuesday, a birthday, every 2 days after it's done).
// The web app, Android app, MCP server and CLI all read and write this shape.

import {
  addDays,
  addMonths,
  daysInMonth,
  diffDays,
  fromParts,
  isCivilDate,
  parts,
  startOfWeek,
  weekday,
  type CivilDate,
  type Weekday,
} from "./dates.ts";

export type Frequency = "day" | "week" | "month" | "year";

export type MonthlyRule =
  /** On this day of the month; 29-31 fall on the last day of shorter months. */
  | { kind: "day"; day: number }
  | { kind: "last" }
  /** The nth weekday of the month; n = -1 is the last one. */
  | { kind: "nth"; n: 1 | 2 | 3 | 4 | -1; weekday: Weekday };

export type RepeatEnd = { kind: "on"; date: CivilDate } | { kind: "count"; count: number };

export interface Repeat {
  freq: Frequency;
  /** Every `interval` days, weeks, months or years. At least 1. */
  interval: number;
  /** Weekly only. Defaults to the weekday of the first date. */
  weekdays?: Weekday[];
  /** Monthly only. Defaults to the day of the month of the first date. */
  monthly?: MonthlyRule;
  end?: RepeatEnd;
  /** Count the interval from when the task is done instead of from the schedule. */
  fromCompletion?: boolean;
}

const MAX_PERIODS = 100_000;

export function validateRepeat(rule: Repeat): string | null {
  if (!Number.isInteger(rule.interval) || rule.interval < 1 || rule.interval > 999) {
    return "The interval must be a whole number from 1 to 999.";
  }
  if (rule.weekdays && rule.freq !== "week") return "Weekdays only apply to weekly repeats.";
  if (rule.weekdays && rule.weekdays.length === 0) return "Pick at least one day of the week.";
  if (rule.monthly && rule.freq !== "month") return "A day of the month only applies to monthly repeats.";
  // "After done" counts the interval from the tick, so it can't also land on chosen days.
  if (rule.fromCompletion && (rule.weekdays || rule.monthly))
    return "A repeat counted from when it's done can't also pick its days.";
  if (
    rule.monthly?.kind === "day" &&
    (!Number.isInteger(rule.monthly.day) || rule.monthly.day < 1 || rule.monthly.day > 31)
  ) {
    return "The day of the month must be from 1 to 31.";
  }
  if (rule.end?.kind === "count" && (!Number.isInteger(rule.end.count) || rule.end.count < 1)) {
    return "The number of times must be at least 1.";
  }
  if (rule.end?.kind === "on" && !isCivilDate(rule.end.date)) {
    return "The end date must be a date like 2026-12-11.";
  }
  return null;
}

/** True when two rules are the same rule, so saving one again changes nothing. */
export function sameRepeat(a: Repeat | undefined, b: Repeat | undefined): boolean {
  if (!a || !b) return a === b;
  const days = (r: Repeat) => [...new Set(r.weekdays ?? [])].sort((x, y) => x - y).join(",");
  const monthly = (m: MonthlyRule | undefined) =>
    !m ? "" : m.kind === "day" ? `day ${m.day}` : m.kind === "last" ? "last" : `nth ${m.n} ${m.weekday}`;
  const end = (e: RepeatEnd | undefined) => (!e ? "" : e.kind === "on" ? `on ${e.date}` : `count ${e.count}`);
  return (
    a.freq === b.freq &&
    a.interval === b.interval &&
    days(a) === days(b) &&
    monthly(a.monthly) === monthly(b.monthly) &&
    end(a.end) === end(b.end) &&
    Boolean(a.fromCompletion) === Boolean(b.fromCompletion)
  );
}

/** Every occurrence of `rule` started on `first`, in order, from `first` itself. */
export function* occurrences(rule: Repeat, first: CivilDate): Generator<CivilDate> {
  let emitted = 0;
  const end = rule.end;
  for (let k = 0; k < MAX_PERIODS; k++) {
    for (const date of periodDates(rule, first, k)) {
      if (date < first) continue;
      if (end?.kind === "on" && date > end.date) return;
      if (end?.kind === "count" && emitted >= end.count) return;
      emitted++;
      yield date;
    }
  }
}

/** Occurrences within [from, to], both inclusive. */
export function occurrencesBetween(
  rule: Repeat,
  first: CivilDate,
  from: CivilDate,
  to: CivilDate,
): CivilDate[] {
  const out: CivilDate[] = [];
  for (const date of occurrences(rule, first)) {
    if (date > to) break;
    if (date >= from) out.push(date);
  }
  return out;
}

/**
 * The next date a repeating task is due after it was done.
 * `current` is the occurrence that was done; `doneOn` is the person's today when they did it.
 * `timesDone` counts every time it has been done, this one included; "after done" repeats
 * need it to know when "N times" is up. `closed` holds later dates already done or skipped.
 * Returns null when the repeat has ended.
 */
export function nextAfterDone(
  rule: Repeat,
  first: CivilDate,
  current: CivilDate,
  doneOn: CivilDate,
  timesDone?: number,
  closed?: ReadonlySet<CivilDate>,
): CivilDate | null {
  if (rule.fromCompletion) {
    if (rule.end?.kind === "count" && timesDone !== undefined && timesDone >= rule.end.count) return null;
    // From the day it was done, early or late.
    const next = advance(rule, doneOn);
    if (rule.end?.kind === "on" && next > rule.end.date) return null;
    return next;
  }
  for (const date of occurrences(rule, first)) {
    if (date > current && !closed?.has(date)) return date;
  }
  return null;
}

/** How many occurrences, counted from `first`, come before `date`. */
export function occurrenceIndex(rule: Repeat, first: CivilDate, date: CivilDate): number {
  let i = 0;
  for (const d of occurrences(rule, first)) {
    if (d >= date) break;
    i++;
  }
  return i;
}

function advance(rule: Repeat, from: CivilDate): CivilDate {
  const [y, m, d] = parts(from);
  switch (rule.freq) {
    case "day":
      return addDays(from, rule.interval);
    case "week":
      return addDays(from, 7 * rule.interval);
    case "month": {
      const [ny, nm] = addMonths(y, m, rule.interval);
      return fromParts(ny, nm, Math.min(d, daysInMonth(ny, nm)));
    }
    case "year":
      return fromParts(y + rule.interval, m, Math.min(d, daysInMonth(y + rule.interval, m)));
  }
}

function periodDates(rule: Repeat, first: CivilDate, k: number): CivilDate[] {
  const [y, m, d] = parts(first);
  switch (rule.freq) {
    case "day":
      return [addDays(first, k * rule.interval)];
    case "week": {
      const days = [...new Set(rule.weekdays ?? [weekday(first)])].sort((a, b) => a - b);
      const weekStart = addDays(startOfWeek(first), 7 * k * rule.interval);
      return days.map((wd) => addDays(weekStart, wd));
    }
    case "month": {
      const [py, pm] = addMonths(y, m, k * rule.interval);
      return [monthDate(py, pm, rule.monthly ?? { kind: "day", day: d })];
    }
    case "year": {
      const py = y + k * rule.interval;
      return [fromParts(py, m, Math.min(d, daysInMonth(py, m)))];
    }
  }
}

export function monthDate(year: number, month: number, rule: MonthlyRule): CivilDate {
  const last = daysInMonth(year, month);
  if (rule.kind === "day") return fromParts(year, month, Math.min(rule.day, last));
  if (rule.kind === "last") return fromParts(year, month, last);
  if (rule.n === -1) {
    const lastDate = fromParts(year, month, last);
    const back = (weekday(lastDate) - rule.weekday + 7) % 7;
    return addDays(lastDate, -back);
  }
  const firstDate = fromParts(year, month, 1);
  const forward = (rule.weekday - weekday(firstDate) + 7) % 7;
  const date = addDays(firstDate, forward + 7 * (rule.n - 1));
  // A fifth week doesn't exist in every month; n is at most 4, so this never overflows.
  return date;
}

/** True when `date` is one of the rule's occurrences. */
export function isOccurrence(rule: Repeat, first: CivilDate, date: CivilDate): boolean {
  if (date < first) return false;
  if (rule.freq === "day" && !rule.end) return diffDays(date, first) % rule.interval === 0;
  for (const d of occurrences(rule, first)) {
    if (d === date) return true;
    if (d > date) return false;
  }
  return false;
}

// One day of a series can move, be skipped or be done on its own. The series keeps a short list of
// those days, each under the rule's own date, and everything else follows the rule. A series has at
// most one occurrence a day, so the day a person is looking at always names one occurrence.

/** One day of a series that doesn't follow the rule. */
export interface RepeatException {
  /** The rule's date it replaces. */
  on: CivilDate;
  /** The day it's on instead (the same day when only its time changed); null when it's done or skipped. */
  to: CivilDate | null;
  /** That day's own time in minutes after midnight, null for none. Unset, it has the series' time. */
  time?: number | null;
}

/** The fields of a repeating task that say which of its days are still open. */
export interface Series {
  repeat: Repeat;
  repeatFirst: CivilDate;
  /** The earliest day an open occurrence is on. */
  date: CivilDate;
  /** The rule date open occurrences start from; everything before it is done or skipped. Unset, it's `date`. */
  repeatFrom?: CivilDate;
  exceptions?: RepeatException[];
  /** The series' time, which a day without its own time has. */
  time?: number;
}

export interface Occurrence {
  /** The rule's date. */
  on: CivilDate;
  /** The day it's on. */
  date: CivilDate;
}

/** More days than anyone changes by hand; past it, a series lets go of its oldest open day. */
export const MAX_EXCEPTIONS = 200;

/** A task's series, or null when it doesn't repeat. */
export function seriesOf(task: { [K in keyof Series]?: Series[K] }): Series | null {
  if (!task.repeat || !task.date) return null;
  const { repeat, date, repeatFrom, exceptions, time } = task;
  return {
    repeat,
    repeatFirst: task.repeatFirst ?? date,
    date,
    ...(repeatFrom !== undefined ? { repeatFrom } : {}),
    ...(exceptions?.length ? { exceptions } : {}),
    ...(time !== undefined ? { time } : {}),
  };
}

const startOf = (s: Series) => s.repeatFrom ?? s.date;

/** The open occurrences on or after `from`, by the day they're on. */
export function* openOccurrences(s: Series, from: CivilDate = ""): Generator<Occurrence> {
  const start = startOf(s);
  const changed = new Set((s.exceptions ?? []).map((x) => x.on));
  const moved = (s.exceptions ?? [])
    .flatMap((x) => (x.to !== null && x.on >= start && x.to >= from ? [{ on: x.on, date: x.to }] : []))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const usual = function* () {
    // The first one shows even off the rule's days: a task moved before exceptions were kept.
    yield start;
    for (const on of occurrences(s.repeat, s.repeatFirst)) if (on > start) yield on;
  };
  for (const on of usual()) {
    if (changed.has(on) || on < from) continue;
    while (moved[0] && moved[0].date < on) yield moved.shift()!;
    yield { on, date: on };
  }
  yield* moved;
}

/** The open occurrence on `date`, or null. */
export function occurrenceOn(s: Series, date: CivilDate): Occurrence | null {
  for (const o of openOccurrences(s, date)) return o.date === date ? o : null;
  return null;
}

/** The time a task has on `date`: that day's own when it was moved with one, else the task's. */
export function timeOn(
  task: Pick<Partial<Series>, "time" | "exceptions">,
  date: CivilDate | undefined,
): number | undefined {
  const own = task.exceptions?.find((x) => x.to !== null && x.to === date)?.time;
  return own === undefined ? task.time : (own ?? undefined);
}

/** The series with open occurrences from `from` on: exceptions before it are dropped, `date` follows. */
function settled(s: Series, from: CivilDate, exceptions: RepeatException[]): Series {
  const { repeatFrom: _from, exceptions: _exceptions, ...rest } = s;
  const kept = exceptions.filter((x) => x.on >= from).sort((a, b) => (a.on < b.on ? -1 : 1));
  const next: Series = { ...rest, repeatFrom: from, ...(kept.length ? { exceptions: kept } : {}) };
  for (const first of openOccurrences(next)) {
    next.date = first.date;
    break;
  }
  if (next.date === from) delete next.repeatFrom;
  return next;
}

const without = (s: Series, on: CivilDate) => (s.exceptions ?? []).filter((x) => x.on !== on);

/**
 * Closes the occurrence of rule date `on`, done or skipped, and leaves every other day alone.
 * `today` and `timesDone` (set when it was ticked, not skipped) are for "after done" repeats.
 * Returns null when nothing is left.
 */
export function closeOccurrence(
  s: Series,
  on: CivilDate,
  today: CivilDate,
  timesDone?: number,
): Series | null {
  const start = startOf(s);
  const rest = without(s, on);
  // Ticking an "after done" repeat always counts again from today, whichever day was ticked.
  if (on !== start && !(s.repeat.fromCompletion && timesDone !== undefined))
    return settled(s, start, [...rest, { on, to: null }]);
  const closed = new Set(rest.flatMap((x) => (x.to === null ? [x.on] : [])));
  const doneOn = on > start && on > today ? on : today;
  const next = nextAfterDone(s.repeat, s.repeatFirst, on, doneOn, timesDone, closed);
  return next === null ? null : settled(s, next, rest);
}

/**
 * Moves the occurrence of rule date `on` to the day `to`, with its own `time` when one is given.
 * On a day the series already has, the two become one.
 */
export function moveOccurrence(s: Series, on: CivilDate, to: CivilDate, time?: number | null): Series {
  const start = startOf(s);
  const rest = without(s, on);
  const own = time === undefined ? s.exceptions?.find((x) => x.on === on)?.time : time;
  const differs = own !== undefined && own !== (s.time ?? null);
  const change = (rule: CivilDate): RepeatException[] =>
    rule === to && !differs ? [] : [{ on: rule, to, ...(differs ? { time: own } : {}) }];
  // "After done" has no usual day to come back on, so it simply waits on the new day.
  if (s.repeat.fromCompletion && on === start)
    return settled(s, to, [...rest.filter((x) => x.on !== to && x.to !== to), ...change(to)]);
  const there = occurrenceOn(s, to);
  if (there && there.on !== on) {
    const merged = closeOccurrence(s, on, to) ?? s;
    return time === undefined ? merged : moveOccurrence(merged, there.on, to, time);
  }
  return settled(s, start, [...rest, ...change(on)]);
}

/**
 * Moves the earliest open occurrence for a caller that doesn't say which day it means: Android 3.1
 * and older, and agents' calls without `on`. They know one date per series, so going forward passes over the
 * days between, and going back to a usual day (their Undo) opens the series again from there.
 */
export function moveEarliest(s: Series, to: CivilDate, time?: number | null): Series {
  const on = occurrenceOn(s, s.date)?.on ?? startOf(s);
  if (to > s.date || (to < startOf(s) && isOccurrence(s.repeat, s.repeatFirst, to))) {
    const kept = time === undefined ? s.exceptions?.find((x) => x.on === on)?.time : time;
    const again = startAgain(s, to);
    return kept === undefined ? again : moveOccurrence(again, to, to, kept);
  }
  return moveOccurrence(s, on, to, time);
}

/** The series open from `date` on, whatever was done or skipped before. */
export function startAgain(s: Series, date: CivilDate): Series {
  return settled(
    s,
    date,
    without(s, date).filter((x) => x.to !== date),
  );
}

/** Every day at the series' own time again. */
export function withoutOwnTimes(s: Series): Series {
  return settled(
    s,
    startOf(s),
    (s.exceptions ?? []).flatMap(({ on, to }) => (on === to ? [] : [{ on, to }])),
  );
}

/** Lets go of the oldest open days while the list of changed days is too long. Null: it's all ahead. */
export function withinLimit(s: Series, today: CivilDate): Series | null {
  let next = s;
  while ((next.exceptions?.length ?? 0) > MAX_EXCEPTIONS) {
    const shorter = startOf(next) < today ? closeOccurrence(next, startOf(next), today) : null;
    if (!shorter) return null;
    next = shorter;
  }
  return next;
}

/** What one change to a series replaced, so Undo puts back that change and nothing made since. */
export interface SeriesUndo {
  /** Where open occurrences started before the change, and after it. */
  from: CivilDate;
  until: CivilDate;
  /** The days it changed, as they were; `exception` null is a day on its usual date. */
  was: { on: CivilDate; exception: RepeatException | null; reopen?: boolean }[];
}

const sameException = (a: RepeatException | null, b: RepeatException | null) =>
  a === b || (a !== null && b !== null && a.on === b.on && a.to === b.to && a.time === b.time);

export function seriesUndo(before: Series, after: Series): SeriesUndo {
  const from = startOf(before);
  const until = startOf(after);
  const find = (s: Series, on: CivilDate) => s.exceptions?.find((x) => x.on === on) ?? null;
  const changed = [...(before.exceptions ?? []), ...(after.exceptions ?? [])].map((x) => x.on);
  const was: SeriesUndo["was"] = [];
  for (const on of [...new Set(changed)].sort()) {
    if (on < from) continue;
    const [old, now] = [find(before, on), find(after, on)];
    if (on >= until && sameException(old, now)) continue;
    const reopen = on >= until && now?.to === null && old?.to !== null;
    was.push({ on, exception: old, ...(reopen ? { reopen } : {}) });
  }
  return { from, until, was };
}

export function undoSeries(now: Series, { from, until, was: days }: SeriesUndo): Series {
  const start = startOf(now);
  // A day closed before the change and by it, that something opened since, stays open.
  const was = days.filter((w) => !(w.on < until && w.on >= start && w.exception?.to === null));
  // The change opened days again (an older app's Undo): they were done before it, so they close.
  if (from > until) return settled(now, from > start ? from : start, exceptionsAfter(now, was));
  const opened = [...(from < until ? [from] : []), ...was.flatMap((w) => (w.reopen ? [w.on] : []))].sort();
  const first = opened[0] !== undefined && opened[0] < start ? opened[0] : start;
  // Days closed since, by another change, stay closed.
  const touched = new Set(was.map((w) => w.on));
  const since: RepeatException[] = [];
  if (first < start)
    for (const on of occurrences(now.repeat, now.repeatFirst)) {
      if (on >= start) break;
      if (on > first && !(on >= from && on < until) && !touched.has(on)) since.push({ on, to: null });
    }
  return settled(now, first, [...exceptionsAfter(now, was), ...since]);
}

function exceptionsAfter(now: Series, was: SeriesUndo["was"]): RepeatException[] {
  const touched = new Set(was.map((w) => w.on));
  return [
    ...(now.exceptions ?? []).filter((x) => !touched.has(x.on)),
    ...was.flatMap((w) => (w.exception ? [w.exception] : [])),
  ];
}
