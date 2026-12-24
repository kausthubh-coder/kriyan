// Task rows on screen, so keyboard shortcuts can act on the selected one. A row's key is its
// task's id, except on Today when two days of a repeat show (useDay's `rowKeys`).

import type { TaskView } from "@/data/views";

export const rowRegistry = new Map<
  string,
  Pick<TaskView, "_id" | "title" | "done" | "repeat" | "date" | "time" | "event">
>();
