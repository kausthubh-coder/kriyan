// Reminders on Android. The server sends them through Expo push (channel "reminders"), so a
// task added on the web or by an agent still rings the phone. Permission is asked the first
// time a person adds a reminder, never at launch. Tapping a reminder opens its task.
//
// When this build can't get a push token (no Firebase config), the app schedules the next
// week's reminders on the device instead, so reminders still arrive. They ring on the minute:
// app.json asks for USE_EXACT_ALARM (Android 13+, granted with the app) and SCHEDULE_EXACT_ALARM
// (Android 12, on unless the person turns it off), and expo-notifications sets exact alarms
// whenever the system allows them. Without either, Android may hold an alarm up to an hour.

import { useEffect } from "react";
import { Platform } from "react-native";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { router } from "expo-router";
import { useConvexAuth } from "convex/react";
import { api } from "@kriyan/convex/api";
import { addDays, startOfWeek, todayIn } from "@kriyan/core/dates";
import { reminderBody } from "@kriyan/core/format";
import { reminderAnchor, reminderInstants } from "@kriyan/core/reminders";
import { convex } from "@/data/convex";
import { createStore } from "@/data/store";
import { useClock } from "@/data/time";
import { useWeekView, type TaskView } from "@/data/views";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

/** "push": the server sends reminders. "local": this device schedules them. */
const delivery = createStore<"unknown" | "push" | "local" | "off">("unknown");

/** This phone's push token once registered, so signing out can take it back. */
let deviceToken: string | null = null;

async function channel() {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync("reminders", {
    name: "Reminders",
    importance: Notifications.AndroidImportance.HIGH,
  });
}

async function registerToken(): Promise<boolean> {
  try {
    const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
    if (!projectId) return false;
    const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
    await convex.mutation(api.account.registerPush, { token, platform: Platform.OS });
    deviceToken = token;
    return true;
  } catch {
    return false;
  }
}

/** The web caches its shell in a service worker (register.web.ts); a phone has none to register. */
export function registerServiceWorker() {}

/** Asks for permission (once) and registers this device. Call when a reminder is added. */
export async function ensureNotifications(): Promise<boolean> {
  await channel();
  let { status } = await Notifications.getPermissionsAsync();
  if (status !== "granted") ({ status } = await Notifications.requestPermissionsAsync());
  if (status !== "granted") {
    delivery.set("off");
    return false;
  }
  delivery.set((await registerToken()) ? "push" : "local");
  return true;
}

/** Opens the task a tapped reminder is about, once: the last response is kept across mounts. */
function openFrom(response: Notifications.NotificationResponse | null | undefined) {
  if (!response) return;
  Notifications.clearLastNotificationResponse();
  const taskId = response.notification.request.content.data?.taskId;
  if (typeof taskId === "string") router.push(`/task/${taskId}`);
}

/** Mount once in the signed-in app. */
export function useNotifications() {
  const { isAuthenticated } = useConvexAuth();
  useEffect(() => {
    if (!isAuthenticated) return;
    // Already allowed: register quietly. Never prompt here.
    void Notifications.getPermissionsAsync().then(({ status }) => {
      if (status === "granted") void ensureNotifications();
    });
  }, [isAuthenticated]);

  const last = Notifications.useLastNotificationResponse();
  useEffect(() => {
    if (last) openFrom(last);
  }, [last]);

  useLocalReminders();
}

const LOCAL_PREFIX = "kriyan-reminder-";

async function cancelLocalReminders() {
  for (const n of await Notifications.getAllScheduledNotificationsAsync())
    if (n.identifier.startsWith(LOCAL_PREFIX))
      await Notifications.cancelScheduledNotificationAsync(n.identifier);
}

/** Before signing out: this phone stops ringing for the account, from the server and locally. */
export async function forgetDevice(): Promise<void> {
  const token = deviceToken;
  deviceToken = null;
  delivery.set("unknown");
  if (token) await convex.mutation(api.account.unregisterPush, { token }).catch(() => undefined);
  await cancelLocalReminders().catch(() => undefined);
}

function useLocalReminders() {
  const mode = delivery.useValue((d) => d);
  const { today, timeZone } = useClock();
  const thisWeek = useWeekView(startOfWeek(today));
  const nextWeek = useWeekView(addDays(startOfWeek(today), 7));
  useEffect(() => {
    // Once the server sends them, copies scheduled here earlier would ring twice.
    if (mode === "push" || mode === "off") {
      void cancelLocalReminders().catch(() => undefined);
      return;
    }
    if (mode !== "local" || !thisWeek || !nextWeek) return;
    const horizon = addDays(today, 7);
    const tasks: TaskView[] = [...thisWeek.days, ...nextWeek.days]
      .filter((d) => d.date >= today && d.date <= horizon)
      // One that's only due has no day to be listed on: it rings before its deadline.
      .flatMap((d) => [...d.scheduled, ...d.anytime, ...d.deadlines.filter((t) => !t.date)])
      .filter((t) => !t.done && !t.proposedBy && t.reminders.length > 0);
    let cancelled = false;
    void (async () => {
      await cancelLocalReminders();
      const now = Date.now();
      for (const t of tasks) {
        if (cancelled) return;
        const anchor = reminderAnchor(t);
        if (!anchor) continue;
        for (const at of reminderInstants(anchor, t.reminders, timeZone)) {
          if (at <= now) continue;
          await Notifications.scheduleNotificationAsync({
            identifier: `${LOCAL_PREFIX}${t._id}-${anchor.date}-${at}`,
            content: {
              title: t.title,
              body: reminderBody(anchor, todayIn(timeZone, at)),
              data: { taskId: t._id },
            },
            trigger: {
              type: Notifications.SchedulableTriggerInputTypes.DATE,
              date: new Date(at),
              channelId: "reminders",
            },
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mode, thisWeek, nextWeek, today, timeZone]);
}
