import { describe, expect, test } from "vitest";
import { parseTask } from "./parse.ts";

// Tuesday 13 October 2026.
const today = "2026-10-13";
const parse = (s: string) => {
  const { spans: _spans, ...rest } = parseTask(s, today);
  return rest;
};

describe("parseTask", () => {
  test("title, weekday, time, space, repeat and reminder in one sentence", () => {
    expect(parse("essay fri 5pm #school every week remind 1h before")).toEqual({
      title: "essay",
      spaceName: "school",
      date: "2026-10-16",
      time: 17 * 60,
      repeat: { freq: "week", interval: 1 },
      reminders: [{ kind: "before", minutes: 60 }],
    });
  });

  test("a class on Tuesdays and Thursdays with a length", () => {
    expect(parse("Calculus II lecture every tue and thu 9am for 1h30 until dec 11")).toEqual({
      title: "Calculus II lecture",
      date: "2026-10-13",
      time: 9 * 60,
      length: 90,
      repeat: { freq: "week", interval: 1, weekdays: [1, 3], end: { kind: "on", date: "2026-12-11" } },
      reminders: [],
    });
  });

  test("monthly rules: the 1st, the last day, the last Friday", () => {
    expect(parse("rent every month on the 1st remind day before at 20:00")).toEqual({
      title: "rent",
      date: "2026-11-01",
      repeat: { freq: "month", interval: 1, monthly: { kind: "day", day: 1 } },
      reminders: [{ kind: "day", offset: -1, time: 20 * 60 }],
    });
    expect(parse("send invoice every last day").repeat).toEqual({
      freq: "month",
      interval: 1,
      monthly: { kind: "last" },
    });
    expect(parse("send invoice every last day").date).toBe("2026-10-31");
    expect(parse("review every last fri").date).toBe("2026-10-30");
  });

  test("a birthday every year", () => {
    expect(parse("Mum's birthday 16 oct every year")).toEqual({
      title: "Mum's birthday",
      date: "2026-10-16",
      repeat: { freq: "year", interval: 1 },
      reminders: [],
    });
  });

  test("every 2 days after done", () => {
    expect(parse("run every 2 days after done")).toEqual({
      title: "run",
      date: "2026-10-13",
      repeat: { freq: "day", interval: 2, fromCompletion: true },
      reminders: [],
    });
  });

  test("a deadline is not a date", () => {
    expect(parse("problem set due thu")).toEqual({
      title: "problem set",
      deadline: "2026-10-15",
      reminders: [],
    });
  });

  test("a time after the due day is when it's due, not a block today", () => {
    expect(parse("Workshop 8 coding due fri 11:55 PM #cs")).toEqual({
      title: "Workshop 8 coding",
      spaceName: "cs",
      deadline: "2026-10-16",
      dueTime: 23 * 60 + 55,
      reminders: [],
    });
    expect(parse("lab report due at 17:00 on thu")).toEqual({
      title: "lab report",
      deadline: "2026-10-15",
      dueTime: 17 * 60,
      reminders: [],
    });
    expect(parse("essay sat 10am due mon 23:59")).toEqual({
      title: "essay",
      date: "2026-10-17",
      time: 10 * 60,
      deadline: "2026-10-19",
      dueTime: 23 * 60 + 59,
      reminders: [],
    });
  });

  test("due with only a time is due today at that time", () => {
    expect(parse("quiz due 9pm")).toEqual({
      title: "quiz",
      deadline: "2026-10-13",
      dueTime: 21 * 60,
      reminders: [],
    });
  });

  test("a time range sets the time and the length", () => {
    expect(parse("standup tomorrow 9:30-9:45am")).toEqual({
      title: "standup",
      date: "2026-10-14",
      time: 570,
      length: 15,
      reminders: [],
    });
  });

  test("next friday is the Friday of next week; at 5 means the afternoon", () => {
    expect(parse("call next fri at 5")).toEqual({
      title: "call",
      date: "2026-10-23",
      time: 17 * 60,
      reminders: [],
    });
  });

  test("weekdays listed with spaces, and every other weekday", () => {
    expect(parse("yoga every mon wed fri 7am")).toEqual({
      title: "yoga",
      date: "2026-10-14",
      time: 7 * 60,
      repeat: { freq: "week", interval: 1, weekdays: [0, 2, 4] },
      reminders: [],
    });
    expect(parse("team sync every other mon 10:00 for 30m")).toEqual({
      title: "team sync",
      date: "2026-10-19",
      time: 10 * 60,
      length: 30,
      repeat: { freq: "week", interval: 2, weekdays: [0] },
      reminders: [],
    });
  });

  test("a phrase can end at a comma or a full stop", () => {
    expect(parse("Mum's birthday 16 oct every year, remind day before at 20:00")).toEqual({
      title: "Mum's birthday",
      date: "2026-10-16",
      repeat: { freq: "year", interval: 1 },
      reminders: [{ kind: "day", offset: -1, time: 20 * 60 }],
    });
    expect(parse("call the bank tomorrow.")).toEqual({
      title: "call the bank",
      date: "2026-10-14",
      reminders: [],
    });
    expect(parse("buy eggs, milk and bread").title).toBe("buy eggs, milk and bread");
  });

  test("a time on its own puts the task on today, as a reminder does", () => {
    expect(parse("call mum 5pm")).toEqual({
      title: "call mum",
      date: "2026-10-13",
      time: 17 * 60,
      reminders: [],
    });
    expect(parse("call mum fri 5pm").date).toBe("2026-10-16");
  });

  test("a range with am or pm only at the end starts on the same half of the day", () => {
    expect(parse("study 10-12pm")).toMatchObject({ title: "study", time: 10 * 60, length: 120 });
    expect(parse("lunch 11-1pm")).toMatchObject({ title: "lunch", time: 11 * 60, length: 120 });
    expect(parse("gym 6-7pm")).toMatchObject({ title: "gym", time: 18 * 60, length: 60 });
  });

  test("a date that doesn't exist stays in the title", () => {
    expect(parse("flight 2026-02-31")).toEqual({ title: "flight 2026-02-31", reminders: [] });
  });

  test("a plain sentence stays a plain title with no invented length", () => {
    expect(parse("buy oat milk")).toEqual({ title: "buy oat milk", reminders: [] });
  });

  test("nested spaces keep their path", () => {
    expect(parse("ship cli #work/kriyan").spaceName).toBe("work/kriyan");
  });

  test("spans point at each recognised phrase", () => {
    const input = "essay fri 5pm #school";
    const { spans } = parseTask(input, today);
    expect(spans.map((s) => [input.slice(s.start, s.end), s.kind])).toEqual([
      ["fri", "date"],
      ["5pm", "time"],
      ["#school", "space"],
    ]);
  });
  test("spans never run into a phrase taken earlier, so highlights don't overlap", () => {
    const input = "Calculus II lecture every tue and thu 9am for 1h30 #school/calculus";
    const { spans } = parseTask(input, today);
    expect(spans.map((s) => [input.slice(s.start, s.end), s.kind])).toEqual([
      ["every tue and thu", "repeat"],
      ["9am", "time"],
      ["for 1h30", "length"],
      ["#school/calculus", "space"],
    ]);
  });
});

// Each phrase below once landed on another day or time, or left part of itself in the title.
describe("what you type lands when you meant", () => {
  // Thursday 24 December 2026.
  const xmasEve = "2026-12-24";
  const read = (s: string, on = xmasEve) => {
    const { spans: _spans, ...rest } = parseTask(s, on);
    return rest;
  };
  const marked = (s: string) =>
    parseTask(s, xmasEve).spans.map((x) => [s.slice(x.start, x.end), x.kind] as const);

  test("a reminder on a task with only a due date gives it no day", () => {
    expect(read("Essay due mon 5pm remind 1 day before")).toEqual({
      title: "Essay",
      deadline: "2026-12-28",
      dueTime: 17 * 60,
      reminders: [{ kind: "before", minutes: 1440 }],
    });
    // With no due date either, today is still the only day it can ring on.
    expect(read("take tablets remind at 9pm").date).toBe(xmasEve);
    // A time of its own is a plan for today, due date or not.
    expect(read("essay 4pm due mon remind 1h before").date).toBe(xmasEve);
  });

  test("a deadline at midnight is the end of that day", () => {
    expect(read("submit essay by midnight")).toEqual({
      title: "submit essay",
      deadline: xmasEve,
      dueTime: 23 * 60 + 59,
      reminders: [],
    });
    expect(read("essay due fri midnight")).toMatchObject({ deadline: "2026-12-25", dueTime: 1439 });
    expect(read("essay due midnight fri")).toMatchObject({ deadline: "2026-12-25", dueTime: 1439 });
    expect(marked("essay due fri midnight")).toEqual([["due fri midnight", "deadline"]]);
  });

  test("a bare time from 1:00 to 6:59 is the afternoon, as at 5 is", () => {
    const time = (s: string) => read(s).time;
    expect(time("call at 5:30")).toBe(17 * 60 + 30);
    expect(time("pick up kids 3:30")).toBe(15 * 60 + 30);
    expect(time("tea 1:00")).toBe(13 * 60);
    expect(time("dinner 6:59")).toBe(18 * 60 + 59);
    expect(read("report due fri 5:30").dueTime).toBe(17 * 60 + 30);
    expect(read("call mum fri remind at 6:30").reminders).toEqual([
      { kind: "day", offset: 0, time: 18 * 60 + 30 },
    ]);
    expect(marked("pick up kids 3:30")).toEqual([["3:30", "time"]]);
  });

  test("a leading zero, am, or a later hour keeps the morning", () => {
    const time = (s: string) => read(s).time;
    expect(time("run 06:30")).toBe(6 * 60 + 30);
    expect(time("feed the baby 03:30")).toBe(3 * 60 + 30);
    expect(time("wake up at 6:30am")).toBe(6 * 60 + 30);
    expect(time("standup 7:00")).toBe(7 * 60);
    expect(time("standup 9:30")).toBe(9 * 60 + 30);
    expect(time("lunch 12:30")).toBe(12 * 60 + 30);
  });

  test("a bare range follows the same rule and stays the length it says", () => {
    const range = (s: string) => [read(s).time, read(s).length];
    expect(range("lab 2:00-3:15")).toEqual([14 * 60, 75]);
    expect(range("gym 6:30-7:30")).toEqual([18 * 60 + 30, 60]);
    expect(range("workshop 9:30-1:00")).toEqual([9 * 60 + 30, 210]);
    expect(range("workshop 9am-1:30")).toEqual([9 * 60, 270]);
    // The 24-hour clock, or no reading later that day: as written.
    expect(range("shift 6:00-14:00")).toEqual([6 * 60, 480]);
    expect(range("run 05:30-06:15")).toEqual([5 * 60 + 30, 45]);
    expect(range("hike 6:30-12:30")).toEqual([6 * 60 + 30, 360]);
    expect(range("run 5am-6:30")).toEqual([5 * 60, 90]);
    expect(range("lab 10:15-11:30")).toEqual([10 * 60 + 15, 75]);
  });

  test("a range past midnight gets its time and length", () => {
    expect(read("party fri 10pm-2am")).toEqual({
      title: "party",
      date: "2026-12-25",
      time: 22 * 60,
      length: 240,
      reminders: [],
    });
    expect(read("shift 22:00-06:00")).toEqual({
      title: "shift",
      date: xmasEve,
      time: 22 * 60,
      length: 480,
      reminders: [],
    });
    expect(read("party sat 10-2am")).toMatchObject({ title: "party", time: 22 * 60, length: 240 });
    expect(read("film 9pm to 12am")).toMatchObject({ title: "film", time: 21 * 60, length: 180 });
    expect(marked("party fri 10pm-2am")).toEqual([
      ["fri", "date"],
      ["10pm-2am", "time"],
    ]);
  });

  test("a range that could be a slip stays in the title", () => {
    for (const s of ["call 3pm-2pm", "gym 6pm-8", "lab 14:00-3:30", "shift 2pm-10am"])
      expect(read(s)).toEqual({ title: s, reminders: [] });
  });

  test("SAT in capitals is the test, unless the whole sentence is in capitals", () => {
    expect(read("register for the SAT")).toEqual({ title: "register for the SAT", reminders: [] });
    expect(read("SAT practice test saturday 9am")).toEqual({
      title: "SAT practice test",
      date: "2026-12-26",
      time: 9 * 60,
      reminders: [],
    });
    expect(marked("SAT practice test saturday 9am")).toEqual([
      ["saturday", "date"],
      ["9am", "time"],
    ]);
    expect(read("CALL MUM SAT 5PM")).toMatchObject({ title: "CALL MUM", date: "2026-12-26" });
    // Only a day and a time, as in "kriyan move 2 SAT 5pm".
    expect(read("SAT 5pm")).toMatchObject({ title: "", date: "2026-12-26", time: 17 * 60 });
    expect(read("gym Sat")).toMatchObject({ title: "gym", date: "2026-12-26" });
  });

  test("weekdays listed with an end date repeat every week until then", () => {
    const typed = "class mon wed fri 10-10:50am until may 7";
    expect(read(typed)).toEqual({
      title: "class",
      date: "2026-12-25",
      time: 10 * 60,
      length: 50,
      repeat: {
        freq: "week",
        interval: 1,
        weekdays: [0, 2, 4],
        end: { kind: "on", date: "2027-05-07" },
      },
      reminders: [],
    });
    expect(marked(typed)).toEqual([
      ["mon wed fri", "repeat"],
      ["10-10:50am", "time"],
      ["until may 7", "repeat"],
    ]);
    // Without an end, or with one inside the week, it may be a single trip.
    expect(read("class mon wed 9am").repeat).toBeUndefined();
    expect(read("conference mon tue until thu").repeat).toBeUndefined();
  });

  test("29 February waits for a leap year", () => {
    expect(read("mom's birthday feb 29 every year")).toEqual({
      title: "mom's birthday",
      date: "2028-02-29",
      repeat: { freq: "year", interval: 1 },
      reminders: [],
    });
    expect(read("renew passport feb 30")).toEqual({ title: "renew passport feb 30", reminders: [] });
  });
});
