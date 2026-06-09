import { RefreshCw } from "lucide-react";
import {
  useScanAllPairs,
  getGetPairsQueryKey,
  getGetZonesQueryKey,
  getGetSignalsQueryKey,
  getGetAlertsQueryKey,
  getGetScannerStatusQueryKey,
  getGetZoneBacktestStatsQueryKey,
  type ScannerStatus,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/hooks/use-toast";

function readApiError(error: unknown): { status?: number; retryAfterMs?: number; message?: string } {
  const e = error as { status?: number; data?: { error?: string; retryAfterMs?: number } } | null;
  return {
    status: e?.status,
    retryAfterMs: e?.data?.retryAfterMs,
    message: e?.data?.error,
  };
}

export function RunScanButton({
  variant = "subtle",
}: {
  variant?: "subtle" | "primary";
}) {
  const queryClient = useQueryClient();
  const { mutate: scanAll, isPending } = useScanAllPairs();

  const handleScan = () => {
    if (isPending) return;
    scanAll(undefined, {
      onSuccess: (summary) => {
        // Update the scanner status cache immediately so "last scanned" reflects
        // this scan instantly, without waiting for the next status refetch.
        queryClient.setQueryData<ScannerStatus>(getGetScannerStatusQueryKey(), {
          scanning: false,
          lastScan: summary,
        });
        queryClient.invalidateQueries({ queryKey: getGetPairsQueryKey() });
        queryClient.invalidateQueries({ queryKey: getGetZonesQueryKey() });
        queryClient.invalidateQueries({ queryKey: getGetSignalsQueryKey() });
        queryClient.invalidateQueries({ queryKey: getGetAlertsQueryKey() });
        queryClient.invalidateQueries({ queryKey: getGetScannerStatusQueryKey() });
        queryClient.invalidateQueries({ queryKey: getGetZoneBacktestStatsQueryKey() });
        toast({
          title: "Scan complete",
          description: `${summary.pairsScanned} pairs scanned · ${summary.totalSignals} signals`,
        });
      },
      onError: (error) => {
        const { status, retryAfterMs, message } = readApiError(error);
        if (status === 429) {
          const secs = retryAfterMs ? Math.ceil(retryAfterMs / 1000) : null;
          toast({
            title: "Slow down",
            description: secs
              ? `Scans are rate-limited. Try again in ${secs}s.`
              : message ?? "Scans are rate-limited. Try again shortly.",
            variant: "destructive",
          });
        } else if (status === 409) {
          toast({
            title: "Scan in progress",
            description: "A scan is already running. Give it a moment.",
          });
        } else {
          toast({
            title: "Scan failed",
            description: message ?? "Could not run the scan. Please try again.",
            variant: "destructive",
          });
        }
      },
    });
  };

  const base =
    "inline-flex items-center gap-2 text-xs px-3 py-2 rounded transition-colors disabled:opacity-60 disabled:cursor-not-allowed";
  const styles =
    variant === "primary"
      ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/40 hover:bg-emerald-500/25"
      : "border border-white/15 text-white hover:bg-white/5";

  return (
    <button onClick={handleScan} disabled={isPending} className={`${base} ${styles}`}>
      <RefreshCw size={13} className={isPending ? "animate-spin" : ""} />
      {isPending ? "Scanning…" : "Run scan"}
    </button>
  );
}
