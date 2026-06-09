import { AlertTriangle, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export function ErrorState({
  title = "Couldn’t load data",
  hint = "Something went wrong while fetching from the server.",
  onRetry,
  className = "",
}: {
  title?: string;
  hint?: string;
  onRetry?: () => void;
  className?: string;
}) {
  return (
    <div className={`flex flex-col items-center justify-center gap-3 px-6 py-16 text-center ${className}`}>
      <div className="p-3 rounded-full bg-red-500/10">
        <AlertTriangle size={22} className="text-red-400" />
      </div>
      <div>
        <p className="text-sm font-medium text-gray-200">{title}</p>
        <p className="text-xs text-gray-500 mt-1">{hint}</p>
      </div>
      {onRetry && (
        <button
          onClick={onRetry}
          className="mt-1 px-3 py-1.5 text-xs rounded border border-white/15 text-gray-200 hover:text-white hover:bg-white/5 transition-colors">
          Retry
        </button>
      )}
    </div>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  hint,
  action,
  className = "",
}: {
  icon?: LucideIcon;
  title: string;
  hint?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex flex-col items-center justify-center gap-3 px-6 py-16 text-center ${className}`}>
      {Icon && (
        <div className="p-3 rounded-full bg-white/5">
          <Icon size={22} className="text-gray-600" />
        </div>
      )}
      <div>
        <p className="text-sm font-medium text-gray-300">{title}</p>
        {hint && <p className="text-xs text-gray-500 mt-1">{hint}</p>}
      </div>
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}
