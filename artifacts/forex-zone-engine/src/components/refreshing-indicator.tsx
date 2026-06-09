import { useIsMutating } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";

export function RefreshingIndicator() {
  const scanning = useIsMutating({ mutationKey: ["scanAllPairs"] }) > 0;
  if (!scanning) return null;

  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-emerald-400">
      <Loader2 size={12} className="animate-spin" />
      Refreshing…
    </span>
  );
}
