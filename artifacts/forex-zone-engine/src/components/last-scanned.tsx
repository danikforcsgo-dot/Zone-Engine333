import { useEffect, useState } from "react";
import { Clock } from "lucide-react";
import { relativeTime } from "../lib/utils";

export function LastScanned({ scannedAt }: { scannedAt: string | null | undefined }) {
  const [, setTick] = useState(0);

  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const label = relativeTime(scannedAt);
  if (!label) return null;

  return (
    <span
      title={scannedAt ? new Date(scannedAt).toLocaleString() : undefined}
      className="inline-flex items-center gap-1 text-xs text-gray-500"
    >
      <Clock size={12} className="text-gray-600" />
      last scanned {label}
    </span>
  );
}
