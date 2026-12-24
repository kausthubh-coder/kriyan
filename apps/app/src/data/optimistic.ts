// What a change looks like before the server answers: the same edit made to every Today view
// Convex already has. Convex throws these away and shows the server's answer when it lands, and
// takes them back when the change is refused.

import type { OptimisticLocalStore } from "convex/browser";
import { api } from "@kriyan/convex/api";
import type { Id } from "@kriyan/convex/dataModel";
import { parseTask } from "@kriyan/core/parse";
import type { TaskView, TodayView } from "./views";

const byTime = (a: TaskView, b: TaskView) =>
  (a.time ?? 1e9) - (b.time ?? 1e9) || a.title.localeCompare(b.title);

function without(view: TodayView, ids: Set<string>): TodayView {
  const keep = <T extends TaskView>(list: T[]) => list.filter((t) => !ids.has(t._id));
  return {
    ...view,
    scheduled: keep(view.scheduled),
    anytime: keep(view.anytime),
    due: keep(view.due),
    earlier: keep(view.earlier),
  };
}

function withTask(view: TodayView, task: TaskView): TodayView {
  return task.time === null
    ? { ...view, anytime: [...view.anytime, task].sort(byTime) }
    : { ...view, scheduled: [...view.scheduled, task].sort(byTime) };
}

/** Tasks land on a day (and a time, and a length) at once. */
export function placeLocal(
  store: OptimisticLocalStore,
  ids: Id<"tasks">[],
  to: { date: string | null; time?: number | null; length?: number | null },
) {
  const all = store.getAllQueries(api.views.today);
  const moving = new Map<string, TaskView>();
  for (const { value } of all)
    for (const t of value ? [...value.scheduled, ...value.anytime, ...value.due, ...value.earlier] : [])
      if ((ids as string[]).includes(t._id)) moving.set(t._id, t);
  if (!moving.size) return;
  const gone = new Set(moving.keys());
  for (const { args, value } of all) {
    if (!value) continue;
    let next = without(value, gone);
    if (value.date === to.date)
      for (const t of moving.values())
        next = withTask(next, {
          ...t,
          date: to.date,
          ...(to.time !== undefined ? { time: to.time } : {}),
          ...(to.length !== undefined ? { length: to.length } : {}),
        });
    store.setQuery(api.views.today, args, next);
  }
}

/** A quick-added sentence shows as the task it will become. */
export function addLocal(
  store: OptimisticLocalStore,
  args: { text: string; date?: string; spaceId?: Id<"spaces"> },
  today: string,
) {
  const parsed = parseTask(args.text, today);
  const date = parsed.date ?? args.date ?? (parsed.time !== undefined ? today : null);
  if (!date || parsed.repeat) return;
  for (const { args: key, value } of store.getAllQueries(api.views.today)) {
    if (!value || value.date !== date) continue;
    const last = parsed.spaceName?.split("/").pop()?.toLowerCase();
    const space = value.spaces.find((s) => s._id === args.spaceId || s.name.toLowerCase() === last);
    store.setQuery(
      api.views.today,
      key,
      withTask(value, {
        _id: `adding-${args.text}` as Id<"tasks">,
        title: parsed.title || args.text.trim(),
        spaceId: space?._id ?? null,
        color: space?.color ?? null,
        spacePath: space?.path ?? null,
        date,
        time: parsed.time ?? null,
        length: parsed.length ?? null,
        deadline: parsed.deadline ?? null,
        dueTime: parsed.dueTime ?? null,
        repeat: null,
        repeatFirst: null,
        repeatText: null,
        reminders: parsed.reminders,
        hasNote: false,
        steps: [],
        event: false,
        goalId: null,
        done: false,
        projected: false,
        proposedBy: null,
        addedBy: null,
        externalId: null,
        prepFor: null,
      }),
    );
  }
}
