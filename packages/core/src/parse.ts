// Quick add: one sentence becomes a task. The same grammar runs in the app, the CLI and MCP.
//
//   essay fri 5pm #school every week remind 1h before
//   standup every weekday 9:30 for 15m
//   rent every month on the 1st remind day before at 20:00
//   mum's birthday 16 oct every year
//   run every 2 days after done
//   problem set due thu
//   workshop 8 coding due fri 23:55
//   class mon wed fri 10-10:50am until may 7

import {
  addDays,
  daysInMonth,
  fromParts,
  isCivilDate,
  parts,
  startOfWeek,
  weekday,
  type CivilDate,
  type Weekday,
} from "./dates.ts";
import { monthDate, type MonthlyRule, type Repeat } from "./repeat.ts";
import type { Reminder } from "./reminders.ts";

export type SpanKind = "space" | "date" | "time" | "length" | "repeat" | "reminder" | "deadline";

export interface ParsedTask {
  title: string;
  spaceName?: string;
  date?: CivilDate;
  /** Minutes after midnight. */
  time?: number;
  /** Minutes. Never invented: only set when the sentence says so. */
  length?: number;
  repeat?: Repeat;
  reminders: Reminder[];
  deadline?: CivilDate;
  /** Minutes after midnight on the deadline: "due fri 23:55". */
  dueTime?: number;
  /** Where each recognised phrase sits in the input, for highlighting. */
  spans: { start: number; end: number; kind: SpanKind }[];
}

const WD =
  "mon(?:day)?|tue(?:s|sday)?|wed(?:s|nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?";
const MONTHS =
  "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const DAYNUM = "(?:[12]\\d|3[01]|0?[1-9])(?:st|nd|rd|th)?";
/** A day of the month with its suffix, so "every 2 days" never reads as "every 2nd". */
const DAYORD = "(?:[12]\\d|3[01]|0?[1-9])(?:st|nd|rd|th)";
const DATE =
  `today|tonight|tomorrow|tmrw?|next\\s+(?:${WD})|this\\s+(?:${WD})|${WD}|in\\s+\\d+\\s+(?:days?|weeks?)|` +
  `${DAYNUM}\\s+(?:${MONTHS})|(?:${MONTHS})\\s+${DAYNUM}|\\d{4}-\\d{2}-\\d{2}`;
const TIME = "\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)|\\d{1,2}:\\d{2}|noon|midnight";
const UNIT_MIN = "m|min|mins|minutes?";
const UNIT_H = "h|hr|hrs|hours?";
const UNIT_D = "d|days?";
/** Where a phrase may end: a space, the end, or punctuation ("every year, remind ..."). */
const END = "(?![^\\s,.;:!?])";
/** Weekdays listed with commas, "and", "&" or just spaces: "mon, wed and fri", "mon wed fri". */
const WD_LIST = `(?:${WD})(?:(?:\\s*(?:,|and|&)\\s*|\\s+)(?:${WD}))*`;

function weekdayOf(word: string): Weekday {
  const key = word.slice(0, 3).toLowerCase();
  return ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].indexOf(key) as Weekday;
}

function monthOf(word: string): number {
  return (
    ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(
      word.slice(0, 3).toLowerCase(),
    ) + 1
  );
}

function onOrAfter(today: CivilDate, wd: Weekday): CivilDate {
  return addDays(today, (wd - weekday(today) + 7) % 7);
}

/** A date phrase from `DATE`, relative to today. */
export function parseDate(text: string, today: CivilDate): CivilDate | null {
  const t = text.trim().toLowerCase().replace(/\s+/g, " ");
  if (t === "today" || t === "tonight") return today;
  if (/^(tomorrow|tmrw?)$/.test(t)) return addDays(today, 1);
  let m = new RegExp(`^next (${WD})$`).exec(t);
  if (m) return addDays(startOfWeek(today), 7 + weekdayOf(m[1]!));
  m = new RegExp(`^(?:this )?(${WD})$`).exec(t);
  if (m) return onOrAfter(today, weekdayOf(m[1]!));
  m = /^in (\d+) (days?|weeks?)$/.exec(t);
  if (m) return addDays(today, Number(m[1]) * (m[2]!.startsWith("week") ? 7 : 1));
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (m) {
    // 2026-02-31 doesn't exist, so it isn't a date.
    const date = fromParts(Number(m[1]), Number(m[2]), Number(m[3]));
    return isCivilDate(date) ? date : null;
  }
  m =
    new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)? (${MONTHS})$`).exec(t) ??
    swap(new RegExp(`^(${MONTHS}) (\\d{1,2})(?:st|nd|rd|th)?$`).exec(t));
  if (m) {
    const day = Number(m[1]);
    const month = monthOf(m[2]!);
    const [y] = parts(today);
    // 29 February can be up to eight years away (2096 to 2104).
    for (let year = y; year <= y + 8; year++) {
      if (day > daysInMonth(year, month)) continue;
      const date = fromParts(year, month, day);
      if (date >= today) return date;
    }
  }
  return null;
}

function swap(m: RegExpExecArray | null): RegExpExecArray | null {
  if (!m) return null;
  const copy = [...m] as unknown as RegExpExecArray;
  copy[1] = m[2]!;
  copy[2] = m[1]!;
  return copy;
}

/** A time phrase from `TIME`, in minutes after midnight. `at 5` means 17:00. */
export function parseClock(text: string, viaAt = false): number | null {
  const t = text.trim().toLowerCase();
  if (t === "noon") return 12 * 60;
  if (t === "midnight") return 0;
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(t);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (min > 59) return null;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    if (m[3] === "am") h = h % 12;
    else h = (h % 12) + 12;
  } else if (!m[2] && viaAt && h >= 1 && h <= 7) {
    h += 12;
  }
  return h < 24 ? h * 60 + min : null;
}

const HALF_DAY = 12 * 60;
const DAY = 24 * 60;
/** 1:00 to 6:59 with no am or pm and no leading zero: the afternoon, as "at 5" is. */
const AFTERNOON = /^[1-6]:\d{2}$/;
/** Only the 24-hour clock writes these: "06:30", "14:00", "0:15". */
const ON_24H = /^0|^1[3-9]|^2\d/;
/** The longest range that may run past midnight: "2pm-10am" is more likely a slip than 20 hours. */
const LONGEST_NIGHT = 16 * 60;

/** A time as a sentence means it: "5:30" is 17:30, while "05:30" and "5:30am" are the morning. */
function spokenClock(text: string, viaAt = false): number | null {
  const time = parseClock(text, viaAt);
  return time !== null && AFTERNOON.test(text.trim()) ? time + HALF_DAY : time;
}

interface ClockRange {
  start: number;
  length: number;
}

/** "10pm-2am": from the evening into the next morning. */
function pastMidnight(start: number, end: number): ClockRange | null {
  const length = end + DAY - start;
  return start >= HALF_DAY && end < HALF_DAY && length <= LONGEST_NIGHT ? { start, length } : null;
}

/** A range with am or pm on at least one side: "9-10:30am", "10-12pm", "9am-1:30", "10pm-2am". */
function meridiemRange(from: string, fromMer: string | undefined, to: string, toMer: string | undefined) {
  let start = parseClock(from + (fromMer ?? toMer));
  let end = parseClock(to + (toMer ?? ""));
  if (start === null || end === null) return null;
  // "10-12pm" is 10:00 to 12:00: a start that borrowed "pm" and landed after the end
  // takes the other half of the day.
  if (!fromMer && start >= end) start = (start + HALF_DAY) % DAY;
  if (!toMer && end <= start && AFTERNOON.test(to)) end += HALF_DAY;
  if (end > start) return { start, length: end - start };
  return toMer === "am" ? pastMidnight(start, end) : null;
}

/** A range of bare times: "2:00-3:15" is the afternoon, "14:00-15:30" and "22:00-06:00" as written. */
function bareRange(from: string, to: string): ClockRange | null {
  const start = parseClock(from);
  const end = parseClock(to);
  if (start === null || end === null) return null;
  if (!ON_24H.test(from) && !ON_24H.test(to)) {
    // It ends the next time the clock shows that time.
    const spoken = AFTERNOON.test(from) ? start + HALF_DAY : start;
    const until = [end, end + HALF_DAY].find((t) => t > spoken && t < DAY);
    if (until !== undefined) return { start: spoken, length: until - spoken };
  }
  if (end > start) return { start, length: end - start };
  // "14:00-3:30" mixes the two clocks and may mean 15:30, so it isn't read as a night.
  if (!to.startsWith("0") && end + HALF_DAY > start) return null;
  return pastMidnight(start, end);
}

function minutesOf(amount: string, unit: string): number {
  const n = Number(amount);
  if (new RegExp(`^(?:${UNIT_D})$`).test(unit)) return Math.round(n * 1440);
  if (new RegExp(`^(?:${UNIT_H})$`).test(unit)) return Math.round(n * 60);
  return Math.round(n);
}

export function parseTask(input: string, today: CivilDate): ParsedTask {
  const out: ParsedTask = { title: "", reminders: [], spans: [] };
  let masked = input;

  // Finds phrases left to right. A rejected match is skipped, an accepted one is blanked out
  // (same length, so later spans keep their positions). Without the "g" flag, stops at the first accepted.
  const take = (pattern: RegExp, kind: SpanKind, handle: (m: RegExpExecArray) => boolean | void) => {
    const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked))) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      if (handle(m) === false) {
        re.lastIndex = m.index + 1;
        continue;
      }
      // A span ends at its last word: trailing spaces may be a phrase already taken (masked).
      out.spans.push({ start: m.index, end: m.index + m[0].trimEnd().length, kind });
      masked = masked.slice(0, m.index) + " ".repeat(m[0].length) + masked.slice(m.index + m[0].length);
      if (!pattern.global) break;
    }
  };

  // #space or #parent/child
  take(/(?<!\S)#([\p{L}\p{N}_\-/]+)/giu, "space", (m) => {
    if (out.spaceName) return false;
    out.spaceName = m[1]!.replace(/[-_]/g, " ");
  });

  // Repeats, with their own "until" and "N times".
  // Most specific first: alternation is ordered.
  const REPEAT_SPEC =
    `every!?\\s+(?:month\\s+on\\s+)?(?:the\\s+)?(?:last\\s+day|(?:first|second|third|fourth|last|1st|2nd|3rd|4th)\\s+(?:${WD})|${DAYORD})` +
    `|every!?\\s+(?:weekdays?|weekend)` +
    `|every!?\\s+(?:other\\s+)?${WD_LIST}` +
    `|every!?\\s+(?:other\\s+|\\d+\\s+)?(?:days?|weeks?|months?|years?)(?:\\s+on)?(?:\\s+${WD_LIST})?` +
    `|daily|weekly|monthly|yearly|annually`;
  take(new RegExp(`(?<!\\S)(${REPEAT_SPEC})(\\s+after\\s+done)?${END}`, "i"), "repeat", (m) => {
    const rule = repeatFrom(m[1]!.toLowerCase().replace(/\s+/g, " "));
    if (!rule) return false;
    if (m[2] || m[1]!.startsWith("every!")) rule.fromCompletion = true;
    out.repeat = rule;
  });
  // "class mon wed fri until may 7": weekdays with an end are a repeat without "every", as long
  // as the end leaves room for them to come round again ("conference mon tue until thu" doesn't).
  if (!out.repeat)
    take(new RegExp(`(?<!\\S)(?:on\\s+)?${WD_LIST}${END}`, "i"), "repeat", (m) => {
      const rule: Repeat = { freq: "week", interval: 1, weekdays: weekdaysIn(m[0]) };
      const until = new RegExp(`(?<!\\S)(?:until|till)\\s+(${DATE})${END}`, "i").exec(masked);
      const end = until ? parseDate(until[1]!, today) : null;
      if (rule.weekdays!.length < 2 || !end || end < addDays(firstOccurrence(rule, today), 7)) return false;
      out.repeat = rule;
    });
  // "until dec 11" and "10 times" end a repeat wherever they appear in the sentence.
  take(new RegExp(`(?<!\\S)(?:until|till)\\s+(${DATE})${END}`, "i"), "repeat", (m) => {
    const until = out.repeat ? parseDate(m[1]!, today) : null;
    if (!until || !out.repeat) return false;
    out.repeat.end = { kind: "on", date: until };
  });
  take(new RegExp(`(?<!\\S)(?:for\\s+)?(\\d+)\\s+times${END}`, "i"), "repeat", (m) => {
    if (!out.repeat) return false;
    out.repeat.end = { kind: "count", count: Number(m[1]) };
  });

  // remind 10m before / remind 1 day before / remind at 8am / remind day before at 20:00 (chainable with "and")
  const ONE_REMINDER = `(?:(\\d+(?:\\.\\d+)?)\\s*(${UNIT_MIN}|${UNIT_H}|${UNIT_D})\\s+before|(?:the\\s+)?(day\\s+before|on\\s+the\\s+day)\\s+at\\s+(${TIME})|at\\s+(${TIME}))`;
  take(
    new RegExp(`(?<!\\S)remind(?:\\s+me)?\\s+${ONE_REMINDER}(?:\\s+and\\s+${ONE_REMINDER})*${END}`, "gi"),
    "reminder",
    (m) => {
      const each = new RegExp(ONE_REMINDER, "gi");
      let r: RegExpExecArray | null;
      while ((r = each.exec(m[0]))) {
        if (r[1] && r[2])
          out.reminders.push({ kind: "before", minutes: minutesOf(r[1], r[2].toLowerCase()) });
        else if (r[3] && r[4]) {
          const time = spokenClock(r[4]);
          if (time !== null)
            out.reminders.push({ kind: "day", offset: r[3].toLowerCase().startsWith("day") ? -1 : 0, time });
        } else if (r[5]) {
          const time = spokenClock(r[5], true);
          if (time !== null) out.reminders.push({ kind: "day", offset: 0, time });
        }
      }
    },
  );

  // due fri / by 13 oct / due fri 23:55 / due at 5pm on fri. A time inside the phrase is when
  // it's due, not when it's planned: "due fri 5pm" is no 5pm block today.
  take(
    new RegExp(
      `(?<!\\S)(?:due|by)\\s+(?:(${DATE})(?:\\s+(?:at\\s+)?(${TIME}))?|(?:at\\s+)?(${TIME})(?:\\s+(?:on\\s+)?(${DATE}))?)${END}`,
      "i",
    ),
    "deadline",
    (m) => {
      const dayText = m[1] ?? m[4];
      const timeText = m[2] ?? m[3];
      const date = dayText ? parseDate(dayText, today) : today;
      if (!date) return false;
      // Due at midnight is the end of that day, not the 00:00 it began with.
      const time = !timeText ? undefined : /^midnight$/i.test(timeText) ? DAY - 1 : spokenClock(timeText);
      if (time === null) return false;
      out.deadline = date;
      if (time !== undefined) out.dueTime = time;
    },
  );

  // for 1h / for 30 min / for 1h30
  take(
    new RegExp(
      `(?<!\\S)for\\s+(\\d+(?:\\.\\d+)?)\\s*(${UNIT_H}|${UNIT_MIN})(?:\\s*(\\d+)\\s*(?:${UNIT_MIN})?)?${END}`,
      "i",
    ),
    "length",
    (m) => {
      let minutes = minutesOf(m[1]!, m[2]!.toLowerCase());
      if (m[3]) minutes += Number(m[3]);
      if (minutes <= 0 || minutes > 24 * 60) return false;
      out.length = minutes;
    },
  );

  // 9-10:30am, 14:00-15:30, 10pm-2am
  take(
    new RegExp(
      `(?<!\\S)(?:at\\s+)?(\\d{1,2}(?::\\d{2})?)\\s*(am|pm)?\\s*(?:-|–|to)\\s*(\\d{1,2}(?::\\d{2})?)\\s*(am|pm)?${END}`,
      "i",
    ),
    "time",
    (m) => {
      const [from, to] = [m[1]!, m[3]!];
      const [fromMer, toMer] = [m[2]?.toLowerCase(), m[4]?.toLowerCase()];
      const bare = !fromMer && !toMer;
      if (bare && !(from.includes(":") && to.includes(":"))) return false;
      const range = bare ? bareRange(from, to) : meridiemRange(from, fromMer, to, toMer);
      if (!range) return false;
      out.time = range.start;
      out.length ??= range.length;
    },
  );

  // 5pm / at 17:00 / at 5 / noon
  take(new RegExp(`(?<!\\S)(at\\s+)?(${TIME}|\\d{1,2})${END}`, "i"), "time", (m) => {
    if (out.time !== undefined) return false;
    const viaAt = Boolean(m[1]);
    if (!viaAt && /^\d{1,2}$/.test(m[2]!)) return false;
    const time = spokenClock(m[2]!, viaAt);
    if (time === null) return false;
    out.time = time;
  });

  // today / fri / next fri / 13 oct / in 3 days (optionally "on")
  take(new RegExp(`(?<!\\S)(?:on\\s+)?(${DATE})${END}`, "i"), "date", (m) => {
    if (out.date) return false;
    // "register for the SAT" is about the test. In "CALL MUM SAT", or with nothing else but
    // phrases already read ("SAT 5pm"), capitals say nothing.
    const others = masked.slice(0, m.index) + masked.slice(m.index + m[0].length);
    if (/\bSAT\b/.test(m[1]!) && /\p{Ll}/u.test(others)) return false;
    const date = parseDate(m[1]!, today);
    if (!date) return false;
    out.date = date;
    if (/^tonight$/i.test(m[1]!) && out.time === undefined) out.time = 20 * 60;
  });

  if (out.repeat && !out.date) out.date = firstOccurrence(out.repeat, today);
  // A time needs a day to show on, and a reminder one to ring on: today, unless the sentence
  // names one. With a due date, reminders count back from that instead (see reminderAnchor).
  if (!out.date && (out.time !== undefined || (out.reminders.length && !out.deadline))) out.date = today;
  // Punctuation a phrase left behind goes too: "Mum's birthday ," and "call the bank .".
  out.title = masked
    .replace(/\s+/g, " ")
    .replace(/(^|\s)[,.;:!?]+(?=\s|$)/g, "$1")
    .replace(/[\s,;:]+$/, "")
    .trim();
  out.spans.sort((a, b) => a.start - b.start);
  return out;
}

function repeatFrom(spec: string): Repeat | null {
  const s = spec.replace(/^every!/, "every");
  const simple: Record<string, Repeat> = {
    daily: { freq: "day", interval: 1 },
    weekly: { freq: "week", interval: 1 },
    monthly: { freq: "month", interval: 1 },
    yearly: { freq: "year", interval: 1 },
    annually: { freq: "year", interval: 1 },
    "every weekday": { freq: "week", interval: 1, weekdays: [0, 1, 2, 3, 4] },
    "every weekdays": { freq: "week", interval: 1, weekdays: [0, 1, 2, 3, 4] },
    "every weekend": { freq: "week", interval: 1, weekdays: [5, 6] },
  };
  if (simple[s]) return { ...simple[s] };

  let m = new RegExp(`^every (other |\\d+ )?(days?|weeks?|months?|years?)(?: on)?((?: ${WD_LIST})?)$`).exec(
    s,
  );
  if (m) {
    const interval = m[1]?.trim() === "other" ? 2 : m[1] ? Number(m[1]) : 1;
    const freq = m[2]!.replace(/s$/, "") as Repeat["freq"];
    const rule: Repeat = { freq, interval };
    const days = weekdaysIn(m[3] ?? "");
    if (days.length) {
      if (freq !== "week") return null;
      rule.weekdays = days;
    }
    return rule;
  }
  m = new RegExp(`^every (other )?(${WD_LIST})$`).exec(s);
  if (m) return { freq: "week", interval: m[1] ? 2 : 1, weekdays: weekdaysIn(m[2]!) };

  m = new RegExp(
    `^every (?:month on )?(?:the )?(last day|(first|second|third|fourth|last|1st|2nd|3rd|4th) (${WD})|(${DAYNUM}))$`,
  ).exec(s);
  if (m) {
    let monthly: MonthlyRule;
    if (m[1] === "last day") monthly = { kind: "last" };
    else if (m[2]) {
      const n = {
        first: 1,
        "1st": 1,
        second: 2,
        "2nd": 2,
        third: 3,
        "3rd": 3,
        fourth: 4,
        "4th": 4,
        last: -1,
      }[m[2]] as 1 | 2 | 3 | 4 | -1;
      monthly = { kind: "nth", n, weekday: weekdayOf(m[3]!) };
    } else {
      // "every 15" without a suffix reads as an interval, not a day of the month.
      if (!/(st|nd|rd|th)$/.test(m[4]!)) return null;
      monthly = { kind: "day", day: parseInt(m[4]!, 10) };
    }
    return { freq: "month", interval: 1, monthly };
  }
  return null;
}

function weekdaysIn(text: string): Weekday[] {
  const found = text.toLowerCase().match(new RegExp(WD, "g")) ?? [];
  return [...new Set(found.map(weekdayOf))].sort((a, b) => a - b);
}

/** The first date on or after today that a new repeat lands on. */
export function firstOccurrence(rule: Repeat, today: CivilDate): CivilDate {
  if (rule.freq === "week" && rule.weekdays?.length) {
    const candidates = rule.weekdays.map((wd) => onOrAfter(today, wd));
    return candidates.sort()[0]!;
  }
  if (rule.freq === "month" && rule.monthly) {
    const [y, m] = parts(today);
    for (let k = 0; k < 13; k++) {
      const yy = y + Math.floor((m - 1 + k) / 12);
      const mm = ((m - 1 + k) % 12) + 1;
      const date = monthDate(yy, mm, rule.monthly);
      if (date >= today) return date;
    }
  }
  return today;
}
