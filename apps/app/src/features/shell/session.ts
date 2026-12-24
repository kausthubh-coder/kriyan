// Once signed in: create the profile on first sign-in and keep its time zone current.

import { useEffect } from "react";
import { useConvexAuth, useMutation } from "convex/react";
import { api } from "@kriyan/convex/api";
import { deviceTimeZone, onReturn } from "@/data/time";
import { useProfile } from "@/data/views";

export function useSession() {
  const { isAuthenticated } = useConvexAuth();
  const ensureProfile = useMutation(api.account.ensureProfile);
  const savedZone = useProfile()?.timeZone;
  useEffect(() => {
    if (!isAuthenticated) return;
    void ensureProfile({ timeZone: deviceTimeZone() }).catch(() => undefined);
  }, [isAuthenticated, ensureProfile]);

  // Coming back to this device after it, or another one, was in a different zone. Only then:
  // two open devices in two zones would otherwise keep taking the profile from each other.
  useEffect(() => {
    if (!isAuthenticated || savedZone === undefined) return;
    return onReturn(() => {
      const timeZone = deviceTimeZone();
      if (timeZone !== savedZone) void ensureProfile({ timeZone }).catch(() => undefined);
    });
  }, [isAuthenticated, ensureProfile, savedZone]);
}
