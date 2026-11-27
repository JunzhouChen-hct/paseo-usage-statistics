import { useRpc } from "@getpaseo/plugin/client";
import { useIsMutating, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { readSubscription } from "../shared/subscription";

const REPORT_REFRESH_MS = 5 * 60_000;
const CLOCK_TICK_MS = 15_000;

export const redemptionMutationKey = (hostId: string) => ["codex-subscription", hostId, "redeem"];

export function useSubscriptionReport(hostId: string) {
  const read = useRpc(readSubscription);
  const redeeming = useIsMutating({ mutationKey: redemptionMutationKey(hostId) }) > 0;
  return useQuery({
    queryKey: ["codex-subscription", hostId, "report"],
    queryFn: () => read({}),
    enabled: !redeeming,
    staleTime: REPORT_REFRESH_MS,
    refetchInterval: REPORT_REFRESH_MS,
    refetchIntervalInBackground: false,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function useQuotaClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(interval);
  }, []);
  return now;
}
