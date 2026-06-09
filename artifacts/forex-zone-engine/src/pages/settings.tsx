import { useGetScannerStatus, getGetScannerStatusQueryKey } from "@workspace/api-client-react";
import { ErrorState } from "../components/empty-state";

export default function Settings() {
  const { data, isLoading, isError, refetch } = useGetScannerStatus({
    query: { queryKey: getGetScannerStatusQueryKey() },
  });

  const lastScan = data?.lastScan ?? null;

  return (
    <div>
      <h1 className="text-xl font-semibold text-white mb-6">Settings</h1>
      <div className="bg-[#111827] border border-white/5 rounded-lg overflow-hidden">
        {isLoading ? (
          <div className="p-6">
            <p className="text-sm text-gray-500">Loading settings…</p>
          </div>
        ) : isError ? (
          <ErrorState
            title="Couldn’t load settings"
            hint="The server isn’t responding. Check the connection and try again."
            onRetry={() => refetch()}
          />
        ) : (
          <div className="p-6 space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-400">Scanner status</span>
              <span className="text-sm text-white">
                {data?.scanning ? "Scanning…" : "Idle"}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-400">Last scan</span>
              <span className="text-sm text-white">
                {lastScan ? new Date(lastScan.scannedAt).toLocaleString() : "—"}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-400">Data source</span>
              <span className="text-sm text-white">
                {lastScan ? lastScan.dataSource : "—"}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
