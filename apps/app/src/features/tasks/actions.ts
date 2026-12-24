// What happens when a person ticks, deletes or moves a task. Undo instead of asking.
// These run outside components (the command menu and shortcuts call them too).

import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "@kriyan/convex/api";
import type { Id } from "@kriyan/convex/dataModel";
import { convex } from "@/data/convex";
import { createStore } from "@/data/store";
import { formatDay } from "@kriyan/core/format";
import { formatClock, todayIn } from "@kriyan/core/dates";
import { deviceTimeZone } from "@/data/time";
import { playSound } from "@/features/feel/sound";
import { showToast, updateToast } from "@/ui/toast";
import { commitHaptic } from "./haptics";

type Completion = FunctionReturnType<typeof api.tasks.complete>;
type SeriesUndo = NonNullable<FunctionReturnType<typeof api.tasks.skip>["undo"]>;

/**
 * Rows ticked a moment ago, by `tickKey`: they show as done and stay in place until the server
 * catches up.
 */
export const ticking = createStore<Record<string, true>>({});

/** A repeat shows a row for each open day, and ticking one leaves the others open. */
export function tickKey(task: { _id: string; date?: string | null }): string {
  return `${task._id}|${task.date ?? ""}`;
}

/** How long a ticked row stays where it was before it moves to Done. */
const LINGER_MS = 900;

function setTicking(id: string, on: boolean) {
  ticking.set((prev) => {
    const next = { ...prev };
    if (on) next[id] = true;
    else delete next[id];
    return next;
  });
}

export function errorText(error: unknown): string {
  const data = (error as { data?: unknown }).data;
  if (typeof data === "string") return data;
  return "That didn't save. Check your connection and try again.";
}

/**
 * Ticks a task off. `date` is the date its row shows, so the server can refuse a stale tick
 * (a projected repeat, or one that already moved on) instead of ticking the wrong occurrence.
 * Events are attended, not ticked.
 */
export function completeTask(task: {
  _id: Id<"tasks">;
  title: string;
  date?: string | null;
  event?: boolean;
}) {
  const id = task._id;
  const key = tickKey(task);
  if (task.event || ticking.get()[key]) return;
  setTicking(key, true);
  commitHaptic();
  playSound("done");
  let completion: Completion | null = null;
  let sent = false;
  let undoAsked = false;
  const undo = (done: Completion) =>
    void convex
      .mutation(api.tasks.undoComplete, { id, completion: done })
      .catch((e: unknown) => showToast(errorText(e)));
  const timer = setTimeout(() => {
    sent = true;
    convex
      .mutation(api.tasks.complete, { id, date: task.date ?? null })
      .then((result) => {
        completion = result;
        // Undo was pressed while the tick was on its way: take it back now that it landed.
        if (undoAsked) return undo(result);
        if (result.next)
          updateToast(
            toast,
            `Done: ${task.title}. Next: ${formatDay(result.next, todayIn(deviceTimeZone()))}`,
          );
      })
      .catch((error: unknown) => {
        showToast(errorText(error));
      })
      .finally(() => setTicking(key, false));
  }, LINGER_MS);
  const toast = showToast(`Done: ${task.title}`, {
    label: "Undo",
    run: () => {
      if (completion) return undo(completion);
      if (sent) {
        undoAsked = true;
        return;
      }
      clearTimeout(timer);
      setTicking(key, false);
    },
  });
}

export function reopenTask(id: Id<"tasks">) {
  void convex.mutation(api.tasks.reopen, { id }).catch((e: unknown) => showToast(errorText(e)));
}

export function deleteTask(task: { _id: Id<"tasks">; title: string }, after?: () => void) {
  void convex
    .mutation(api.tasks.remove, { id: task._id })
    .then(() => {
      after?.();
      showToast(`Deleted: ${task.title}`, {
        label: "Undo",
        run: () => void convex.mutation(api.tasks.restore, { id: task._id }),
      });
    })
    .catch((e: unknown) => showToast(errorText(e)));
}

/** Brings a deleted task back where it was, from Recently deleted. */
export function restoreTask(task: { _id: Id<"tasks">; title: string }) {
  void convex
    .mutation(api.tasks.restore, { id: task._id })
    .then(() => showToast(`Restored: ${task.title}`))
    .catch((e: unknown) => showToast(errorText(e)));
}

/** Skips the day of a repeating task that `task.date` names, and offers Undo. */
export function skipTask(task: Placement) {
  commitHaptic();
  playSound("swoosh");
  return convex
    .mutation(api.tasks.skip, { id: task._id, ...viewed(task) })
    .then(({ next, undo }) => {
      const where = next ? formatDay(next, todayIn(deviceTimeZone())) : "Recently deleted";
      showToast(`Skipped: ${task.title}. Next: ${where}`, {
        label: "Undo",
        run: () =>
          void (next ? undoMove([{ ...task, undo }]) : convex.mutation(api.tasks.restore, { id: task._id })),
      });
    })
    .catch((e: unknown) => showToast(errorText(e)));
}

/** Where a task sits now, so a move can be undone. */
export interface Placement {
  _id: Id<"tasks">;
  title: string;
  /** The day the row shows; for a repeat, the one a move or a skip is about. */
  date: string | null;
  time: number | null;
  /** What the server gave back for a repeat, to put its days where they were. */
  undo?: SeriesUndo;
}

/** Tells the server which day of a repeat the person was looking at. */
function viewed(task: { date: string | null }): { on?: string } {
  return task.date ? { on: task.date } : {};
}

/** Gives a task a time on `date` (a drag on the timeline). The block itself shows it. */
export function placeTask(task: Pick<Placement, "_id" | "date">, date: string, time: number) {
  playSound("tick");
  return convex
    .mutation(api.tasks.move, { ids: [task._id], date, time, ...viewed(task) })
    .catch((e: unknown) => showToast(errorText(e)));
}

/** Moves tasks to another day (`null`: back to no date), and offers Undo. */
export function moveTasks(tasks: Placement[], date: string | null, time?: number | null) {
  if (!tasks.length) return Promise.resolve();
  commitHaptic();
  playSound("swoosh");
  // Mid-sentence, "Today" and "Tomorrow" are words, not labels (D14): "Moved to tomorrow: Gym".
  const where = date
    ? formatDay(date, todayIn(deviceTimeZone())).replace(/^(Today|Tomorrow)$/, (w) => w.toLowerCase())
    : "no date";
  const [only] = tasks;
  const text =
    tasks.length === 1 && only ? `Moved to ${where}: ${only.title}` : `Moved ${tasks.length} to ${where}`;
  return Promise.all(
    tasks.map((t) =>
      convex.mutation(api.tasks.move, {
        ids: [t._id],
        date,
        ...(time !== undefined ? { time } : {}),
        ...viewed(t),
      }),
    ),
  )
    .then((moved) => {
      const back = tasks.map((t, i) => ({ ...t, undo: moved[i]?.[0]?.undo }));
      showToast(text, { label: "Undo", run: () => void undoMove(back) });
    })
    .catch((e: unknown) => showToast(errorText(e)));
}

/** Moves what's still open today to tomorrow, and offers Undo. */
export function closeDay(today: string) {
  commitHaptic();
  playSound("swoosh");
  return convex
    .mutation(api.tasks.closeDay, { today })
    .then((moved) => {
      if (!moved.length) showToast("Nothing left to move");
      else
        showToast(`Moved ${moved.length} to tomorrow`, {
          label: "Undo",
          run: () => void undoMove(moved),
        });
    })
    .catch((e: unknown) => showToast(errorText(e)));
}

/** Puts each task back on its own day and time; tasks that shared a place move back together. */
async function undoMove(tasks: Placement[]) {
  const groups = new Map<string, Placement[]>();
  const repeats: { _id: Id<"tasks">; undo: SeriesUndo }[] = [];
  for (const t of tasks) {
    if (t.undo) {
      repeats.push({ _id: t._id, undo: t.undo });
      continue;
    }
    const key = `${t.date}|${t.time}`;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  try {
    await Promise.all([
      ...(repeats.length ? [convex.mutation(api.tasks.undoDays, { tasks: repeats })] : []),
      ...[...groups.values()].map((group) => {
        const [{ date, time }] = group as [Placement];
        return convex.mutation(api.tasks.move, { ids: group.map((t) => t._id), date, time });
      }),
    ]);
  } catch (e) {
    showToast(errorText(e));
  }
}

export function updateTask(args: FunctionArgs<typeof api.tasks.update>) {
  return convex.mutation(api.tasks.update, args).catch((e: unknown) => {
    showToast(errorText(e));
  });
}

/**
 * Fill: puts a task at a time on a day with the length the person picked, and offers Undo,
 * which puts its day, time and length back.
 */
export function fillTask(
  task: { _id: Id<"tasks">; title: string; date: string | null; time: number | null; length: number | null },
  date: string,
  time: number,
  length: number,
) {
  commitHaptic();
  playSound("tick");
  const range = `${formatClock(time)}–${formatClock(time + length)}`;
  return convex
    .mutation(api.tasks.update, { id: task._id, date, time, length, ...viewed(task) })
    .then((undo) =>
      showToast(`${task.title}, ${range}`, {
        label: "Undo",
        run: () => {
          if (undo) void undoMove([{ ...task, undo }]);
          void updateTask({
            id: task._id,
            length: task.length,
            ...(undo ? {} : { date: task.date, time: task.time }),
          });
        },
      }),
    )
    .catch((e: unknown) => showToast(errorText(e)));
}

/** Accepts or dismisses an agent's suggestion; Undo isn't offered for a dismissal's delete. */
export function settleProposal(task: { _id: Id<"tasks">; title: string }, accept: boolean) {
  commitHaptic();
  return convex
    .mutation(api.tasks.settleProposals, { accept, ids: [task._id] })
    .then(() => showToast(accept ? `Added: ${task.title}` : `Dismissed: ${task.title}`))
    .catch((e: unknown) => showToast(errorText(e)));
}

/** Checks a habit off for a day (or takes the check back). */
export function checkHabit(habit: { _id: Id<"habits">; title: string }, date: string, done: boolean) {
  commitHaptic();
  if (done) playSound("done");
  return convex
    .mutation(api.organize.checkHabit, { id: habit._id, date, done })
    .then(() => {
      if (done)
        showToast(`${habit.title}, done today`, {
          label: "Undo",
          run: () => void convex.mutation(api.organize.checkHabit, { id: habit._id, date, done: false }),
        });
    })
    .catch((e: unknown) => showToast(errorText(e)));
}
