import { describe, expect, test } from "vitest";
import { addDays } from "./dates.ts";
import {
  closeOccurrence,
  MAX_EXCEPTIONS,
  moveEarliest,
  moveOccurrence,
  nextAfterDone,
  occurrenceOn,
  occurrences,
  occurrencesBetween,
  openOccurrences,
  sameRepeat,
  seriesUndo,
  timeOn,
  undoSeries,
  validateRepeat,
  withinLimit,
  withoutOwnTimes,
  type Repeat,
  type Series,
} from "./repeat.ts";

const take = (rule: Repeat, first: string, n: number) => {
  const out: string[] = [];
  for (const d of occurrences(rule, first)) {
    out.push(d);
    if (out.length === n) break;
  }
  return out;
};

describe("occurrences", () => {
  test("a class every Tuesday and Thursday", () => {
    expect(take({ freq: "week", interval: 1, weekdays: [1, 3] }, "2026-10-13", 5)).toEqual([
      "2026-10-13",
      "2026-10-15",
      "2026-10-20",
      "2026-10-22",
      "2026-10-27",
    ]);
  });

  test("a weekly rule starting mid-week skips days before the first date", () => {
    expect(take({ freq: "week", interval: 2, weekdays: [0, 4] }, "2026-10-14", 4)).toEqual([
      "2026-10-16",
      "2026-10-26",
      "2026-10-30",
      "2026-11-09",
    ]);
  });

  test("the last day of every month", () => {
    expect(take({ freq: "month", interval: 1, monthly: { kind: "last" } }, "2026-01-31", 4)).toEqual([
      "2026-01-31",
      "2026-02-28",
      "2026-03-31",
      "2026-04-30",
    ]);
  });

  test("the 31st falls on the last day of shorter months", () => {
    expect(take({ freq: "month", interval: 1, monthly: { kind: "day", day: 31 } }, "2028-01-31", 3)).toEqual([
      "2028-01-31",
      "2028-02-29",
      "2028-03-31",
    ]);
  });

  test("the second Tuesday and the last Friday", () => {
    expect(
      take({ freq: "month", interval: 1, monthly: { kind: "nth", n: 2, weekday: 1 } }, "2026-10-13", 3),
    ).toEqual(["2026-10-13", "2026-11-10", "2026-12-08"]);
    expect(
      take({ freq: "month", interval: 1, monthly: { kind: "nth", n: -1, weekday: 4 } }, "2026-10-30", 3),
    ).toEqual(["2026-10-30", "2026-11-27", "2026-12-25"]);
  });

  test("a 29 February birthday lands on 28 February in other years", () => {
    expect(take({ freq: "year", interval: 1 }, "2028-02-29", 3)).toEqual([
      "2028-02-29",
      "2029-02-28",
      "2030-02-28",
    ]);
  });

  test("ends after a number of times, or on a date", () => {
    expect(take({ freq: "day", interval: 2, end: { kind: "count", count: 3 } }, "2026-10-13", 10)).toEqual([
      "2026-10-13",
      "2026-10-15",
      "2026-10-17",
    ]);
    expect(
      occurrencesBetween(
        { freq: "week", interval: 1, weekdays: [1, 3], end: { kind: "on", date: "2026-12-11" } },
        "2026-12-01",
        "2026-12-01",
        "2027-01-31",
      ),
    ).toEqual(["2026-12-01", "2026-12-03", "2026-12-08", "2026-12-10"]);
  });
});

describe("nextAfterDone", () => {
  const weekly: Repeat = { freq: "week", interval: 1, weekdays: [1, 3] };

  test("on a schedule, the next occurrence after the one that was done", () => {
    expect(nextAfterDone(weekly, "2026-10-13", "2026-10-15", "2026-10-19")).toBe("2026-10-20");
  });

  test("after done, the interval counts from the day it was done", () => {
    expect(
      nextAfterDone(
        { freq: "day", interval: 2, fromCompletion: true },
        "2026-10-13",
        "2026-10-13",
        "2026-10-16",
      ),
    ).toBe("2026-10-18");
  });

  test("after done, early or late, counts from the day it was done", () => {
    const rule: Repeat = { freq: "day", interval: 2, fromCompletion: true };
    // Due Thu 15 Oct, watered early on Tue 13 Oct: next is Thu, not Sat.
    expect(nextAfterDone(rule, "2026-10-13", "2026-10-15", "2026-10-13", 1)).toBe("2026-10-15");
  });

  test("after done for N times stops after the Nth time", () => {
    const rule: Repeat = { freq: "day", interval: 2, fromCompletion: true, end: { kind: "count", count: 3 } };
    expect(nextAfterDone(rule, "2026-10-13", "2026-10-17", "2026-10-17", 2)).toBe("2026-10-19");
    expect(nextAfterDone(rule, "2026-10-13", "2026-10-19", "2026-10-19", 3)).toBeNull();
  });

  test("returns null once the repeat has ended", () => {
    expect(
      nextAfterDone(
        { freq: "day", interval: 1, end: { kind: "count", count: 2 } },
        "2026-10-13",
        "2026-10-14",
        "2026-10-14",
      ),
    ).toBeNull();
  });
});

test("validateRepeat explains what is wrong", () => {
  expect(validateRepeat({ freq: "week", interval: 1, weekdays: [] })).toBe(
    "Pick at least one day of the week.",
  );
  expect(validateRepeat({ freq: "day", interval: 0 })).toBe(
    "The interval must be a whole number from 1 to 999.",
  );
  expect(validateRepeat({ freq: "month", interval: 1, monthly: { kind: "last" } })).toBeNull();
  expect(validateRepeat({ freq: "month", interval: 1, monthly: { kind: "day", day: 15.5 } })).toBe(
    "The day of the month must be from 1 to 31.",
  );
  expect(validateRepeat({ freq: "day", interval: 1, end: { kind: "on", date: "next week" } })).toBe(
    "The end date must be a date like 2026-12-11.",
  );
  expect(validateRepeat({ freq: "week", interval: 1, weekdays: [0], fromCompletion: true })).toBe(
    "A repeat counted from when it's done can't also pick its days.",
  );
});

test("sameRepeat tells a saved-again rule from a new one", () => {
  const rule: Repeat = { freq: "week", interval: 1, weekdays: [3, 1], end: { kind: "count", count: 6 } };
  expect(
    sameRepeat(rule, { end: { count: 6, kind: "count" }, weekdays: [1, 3], interval: 1, freq: "week" }),
  ).toBe(true);
  expect(sameRepeat(rule, { ...rule, end: { kind: "count", count: 7 } })).toBe(false);
  expect(sameRepeat(rule, undefined)).toBe(false);
  expect(sameRepeat(undefined, undefined)).toBe(true);
});

describe("one day of a series", () => {
  // Thursdays from 3 Dec 2026; New Year's Eve is a Thursday.
  const thursdays: Series = {
    repeat: { freq: "week", interval: 1, weekdays: [3] },
    repeatFirst: "2026-12-03",
    date: "2026-12-03",
  };
  const daily: Series = {
    repeat: { freq: "day", interval: 1 },
    repeatFirst: "2026-12-23",
    date: "2026-12-23",
  };
  /** The open days from `from` through 14 Jan. */
  const open = (s: Series | null, from = "") => {
    const out: string[] = [];
    if (s)
      for (const o of openOccurrences(s, from)) {
        if (o.date > "2027-01-14") break;
        out.push(o.date.slice(5));
      }
    return out;
  };

  test("moving one class leaves every other one, before and after", () => {
    const moved = moveOccurrence(thursdays, "2026-12-31", "2027-01-02");
    expect(open(moved)).toEqual(["12-03", "12-10", "12-17", "12-24", "01-02", "01-07", "01-14"]);
    expect(moved).toEqual({ ...thursdays, exceptions: [{ on: "2026-12-31", to: "2027-01-02" }] });
    // Moved back to its usual day, nothing is left of it.
    expect(moveOccurrence(moved, "2026-12-31", "2026-12-31")).toEqual(thursdays);
  });

  test("the day it's on names an occurrence, wherever the rule had it", () => {
    const moved = moveOccurrence(thursdays, "2026-12-31", "2027-01-02");
    expect(occurrenceOn(moved, "2027-01-02")).toEqual({ on: "2026-12-31", date: "2027-01-02" });
    expect(occurrenceOn(moved, "2026-12-31")).toBeNull();
    expect(occurrenceOn(moved, "2027-01-07")).toEqual({ on: "2027-01-07", date: "2027-01-07" });
  });

  test("one done early doesn't come back on its usual day", () => {
    const early = moveOccurrence({ ...thursdays, date: "2026-12-24" }, "2026-12-24", "2026-12-23");
    expect([early.date, early.repeatFrom]).toEqual(["2026-12-23", "2026-12-24"]);
    expect(open(early)).toEqual(["12-23", "12-31", "01-07", "01-14"]);
    const done = closeOccurrence(early, "2026-12-24", "2026-12-23");
    expect(done).toEqual({ ...thursdays, date: "2026-12-31" });
  });

  test("a later one moved ahead of the others comes first", () => {
    const ahead = moveOccurrence({ ...thursdays, date: "2026-12-24" }, "2026-12-31", "2026-12-22");
    expect([ahead.date, open(ahead)]).toEqual(["2026-12-22", ["12-22", "12-24", "01-07", "01-14"]]);
    const done = closeOccurrence(ahead, "2026-12-31", "2026-12-22")!;
    expect(open(done)).toEqual(["12-24", "01-07", "01-14"]);
    // Once the series passes it, the closed day is forgotten.
    expect(closeOccurrence(done, "2026-12-24", "2026-12-24")).toEqual({ ...thursdays, date: "2027-01-07" });
  });

  test("a week past the next one, both still happen", () => {
    const later = moveOccurrence({ ...thursdays, date: "2026-12-24" }, "2026-12-24", "2027-01-02");
    expect(open(later)).toEqual(["12-31", "01-02", "01-07", "01-14"]);
  });

  test("skipping a class that has met for weeks takes only that day", () => {
    const skipped = closeOccurrence(thursdays, "2026-12-24", "2026-12-24");
    expect(open(skipped)).toEqual(["12-03", "12-10", "12-17", "12-31", "01-07", "01-14"]);
  });

  test("today's can be done while yesterday's is still open", () => {
    const done = closeOccurrence(daily, "2026-12-24", "2026-12-24")!;
    expect(open(done).slice(0, 3)).toEqual(["12-23", "12-25", "12-26"]);
    expect(closeOccurrence(done, "2026-12-23", "2026-12-24")).toEqual({ ...daily, date: "2026-12-25" });
  });

  test("moved onto a day the series already has, the two become one", () => {
    const merged = moveOccurrence(daily, "2026-12-23", "2026-12-24");
    expect(merged).toEqual({ ...daily, date: "2026-12-24" });
    // A time given with the move is the merged day's.
    const timed = moveOccurrence({ ...daily, time: 480 }, "2026-12-23", "2026-12-24", 600);
    expect([timeOn(timed, "2026-12-24"), timeOn(timed, "2026-12-25")]).toEqual([600, 480]);
  });

  test("a time given with a move is that day's alone, and the series' own time clears it", () => {
    const at9: Series = { ...thursdays, time: 540 };
    const moved = moveOccurrence(at9, "2026-12-24", "2026-12-24", 900);
    expect(moved.exceptions).toEqual([{ on: "2026-12-24", to: "2026-12-24", time: 900 }]);
    expect([timeOn(moved, "2026-12-24"), timeOn(moved, "2026-12-31")]).toEqual([900, 540]);
    expect(moveOccurrence(moved, "2026-12-24", "2026-12-24", 540)).toEqual(at9);
    expect(timeOn(moveOccurrence(at9, "2026-12-24", "2026-12-24", null), "2026-12-24")).toBeUndefined();
    const away = moveOccurrence(moved, "2026-12-24", "2026-12-26");
    expect(timeOn(away, "2026-12-26")).toBe(900);
    expect(withoutOwnTimes(away).exceptions).toEqual([{ on: "2026-12-24", to: "2026-12-26" }]);
  });

  test("for 3 times is three ticks, moved or not", () => {
    const course: Series = {
      repeat: { freq: "week", interval: 1, end: { kind: "count", count: 3 } },
      repeatFirst: "2026-12-24",
      date: "2026-12-24",
    };
    let left: Series | null = moveOccurrence(course, "2026-12-24", "2026-12-22");
    const done: string[] = [];
    while (left) {
      const { on, date } = occurrenceOn(left, left.date)!;
      done.push(date);
      left = closeOccurrence(left, on, date);
    }
    expect(done).toEqual(["2026-12-22", "2026-12-31", "2027-01-07"]);
  });

  test("after done: a move waits on the new day, and a tick counts from today", () => {
    const water: Series = {
      repeat: { freq: "day", interval: 3, fromCompletion: true },
      repeatFirst: "2026-12-20",
      date: "2026-12-23",
    };
    const moved = moveOccurrence(water, "2026-12-23", "2026-12-22");
    expect(moved).toEqual({ ...water, date: "2026-12-22" });
    expect(closeOccurrence(moved, "2026-12-22", "2026-12-24", 1)).toEqual({ ...water, date: "2026-12-27" });
  });

  test("a caller that names no day moves the earliest one, and moving it back undoes that", () => {
    const now: Series = { ...thursdays, date: "2026-12-24" };
    const early = moveEarliest(now, "2026-12-23");
    expect(open(early)).toEqual(["12-23", "12-31", "01-07", "01-14"]);
    expect(moveEarliest(early, "2026-12-24")).toEqual(now);
    // Forward, it passes over the days between, as Android 3.1 shows it.
    const later = moveEarliest(now, "2027-01-02");
    expect(open(later)).toEqual(["01-02", "01-07", "01-14"]);
    expect(moveEarliest(later, "2026-12-24")).toEqual(now);
    // Its Undo for a skip is a move back to the day skipped.
    const skipped = closeOccurrence(now, "2026-12-24", "2026-12-24")!;
    expect(moveEarliest(skipped, "2026-12-24")).toEqual(now);
  });

  test("past the limit, a series lets go of its oldest open day", () => {
    let s: Series = { ...daily, repeatFirst: "2026-01-01", date: "2026-01-01" };
    // The 1st is never done; every day after it is.
    for (let i = 1; i <= MAX_EXCEPTIONS + 1; i++) {
      const day = addDays("2026-01-01", i);
      s = withinLimit(closeOccurrence(s, day, day)!, day)!;
    }
    expect([s.date, s.exceptions]).toEqual([addDays("2026-01-01", MAX_EXCEPTIONS + 2), undefined]);
    const ahead = {
      ...thursdays,
      exceptions: Array.from({ length: MAX_EXCEPTIONS + 1 }, (_, i) => ({
        on: addDays("2026-12-10", 7 * i),
        to: null,
      })),
    };
    expect(withinLimit(ahead, "2026-12-03")).toBeNull();
  });

  describe("Undo", () => {
    test("puts back exactly what one change replaced", () => {
      const start = moveOccurrence({ ...thursdays, time: 540 }, "2026-12-31", "2027-01-02", 600);
      const changes: Series[] = [
        moveOccurrence(start, "2026-12-31", "2027-01-03", 700),
        moveOccurrence(start, "2026-12-03", "2026-12-04"),
        moveOccurrence(start, "2026-12-03", "2026-12-10"),
        moveEarliest(start, "2027-01-05"),
        moveEarliest(start, "2026-11-26"),
        closeOccurrence(start, "2026-12-03", "2026-12-24")!,
        closeOccurrence(start, "2026-12-31", "2026-12-24")!,
        withoutOwnTimes(start),
      ];
      for (const after of changes) {
        expect(after).not.toEqual(start);
        expect(undoSeries(after, seriesUndo(start, after))).toEqual(start);
      }
    });

    test("leaves what changed since", () => {
      const agent = moveOccurrence(thursdays, "2026-12-31", "2027-01-02");
      const undo = seriesUndo(thursdays, agent);
      const person = moveOccurrence(agent, "2027-01-07", "2027-01-08");
      expect(undoSeries(person, undo).exceptions).toEqual([{ on: "2027-01-07", to: "2027-01-08" }]);
      // Once that class is behind, there's nothing to move back.
      const past: Series = { ...thursdays, date: "2027-01-07" };
      expect(undoSeries(past, undo)).toEqual(past);
    });

    test("two ticks undone in either order open just the day each one closed", () => {
      const first = closeOccurrence(daily, "2026-12-24", "2026-12-24")!;
      const both = closeOccurrence(first, "2026-12-23", "2026-12-24")!;
      const undoToday = seriesUndo(daily, first);
      const undoYesterday = seriesUndo(first, both);
      expect(undoSeries(both, undoYesterday)).toEqual(first);
      const todayOnly = undoSeries(both, undoToday);
      expect(todayOnly).toEqual({ ...daily, date: "2026-12-24" });
      expect(undoSeries(todayOnly, undoYesterday)).toEqual(daily);
    });

    test("an older one opens alone, and the days done since stay done", () => {
      const one = closeOccurrence(daily, "2026-12-23", "2026-12-23")!;
      const three = closeOccurrence(
        closeOccurrence(one, "2026-12-24", "2026-12-24")!,
        "2026-12-25",
        "2026-12-25",
      )!;
      expect(open(undoSeries(three, seriesUndo(daily, one))).slice(0, 3)).toEqual([
        "12-23",
        "12-26",
        "12-27",
      ]);
    });
  });
});
