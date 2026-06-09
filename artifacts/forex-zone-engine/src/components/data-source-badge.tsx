import { Database, FlaskConical, Layers } from "lucide-react";

type DataSource = "real" | "demo" | "mixed";

const config: Record<DataSource, {
  label: string;
  className: string;
  icon: React.ElementType;
  title: string;
}> = {
  real: {
    label: "Live Data",
    className: "border-emerald-500/40 text-emerald-400 bg-emerald-500/10",
    icon: Database,
    title: "Built on real Yahoo market data",
  },
  demo: {
    label: "Demo Data",
    className: "border-amber-500/40 text-amber-400 bg-amber-500/10",
    icon: FlaskConical,
    title: "Using demo fallback candles — real market data unavailable",
  },
  mixed: {
    label: "Mixed Data",
    className: "border-blue-500/40 text-blue-400 bg-blue-500/10",
    icon: Layers,
    title: "Some pairs use real market data, others fell back to demo candles",
  },
};

export function DataSourceBadge({
  source,
  size = "md",
}: {
  source: DataSource;
  size?: "sm" | "md";
}) {
  const c = config[source];
  const Icon = c.icon;
  const pad = size === "sm" ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-0.5 text-xs";
  const iconSize = size === "sm" ? 10 : 12;
  return (
    <span
      title={c.title}
      className={`inline-flex items-center gap-1 rounded border font-medium ${pad} ${c.className}`}
    >
      <Icon size={iconSize} />
      {c.label}
    </span>
  );
}
