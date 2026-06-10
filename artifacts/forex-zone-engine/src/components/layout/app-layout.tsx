import { Link, useLocation } from "wouter";
import { Home, TrendingUp, Target, BarChart2, BookOpen, Bot, Settings } from "lucide-react";
import { useGetSessions, getGetSessionsQueryKey } from "@workspace/api-client-react";
import { cn } from "@/lib/utils";
import { RefreshingIndicator } from "@/components/refreshing-indicator";

const navItems = [
  { href: "/", label: "Dashboard", icon: Home },
  { href: "/pairs", label: "Pairs", icon: TrendingUp },
  { href: "/zones", label: "Zones", icon: Target },
  { href: "/signals", label: "Signals & Alerts", icon: BarChart2, matches: ["/signals", "/alerts"] },
  { href: "/journal", label: "Journal", icon: BookOpen },
  { href: "/paper-bot", label: "Paper Bot", icon: Bot },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function AppLayout({ children }: { children: React.ReactNode }) {
  const [location] = useLocation();
  const { data: sessionsData } = useGetSessions({ query: { queryKey: getGetSessionsQueryKey(), refetchInterval: 60000 } });
  const currentSession = sessionsData?.currentSession ?? "Off Hours";

  return (
    <div className="flex h-screen bg-[#0b0f1a] text-white overflow-hidden">
      <aside className="w-48 flex-shrink-0 bg-[#0d1220] border-r border-white/5 flex flex-col">
        <div className="px-5 py-5">
          <h1 className="text-sm font-bold text-white tracking-wide">Forex Zone Trader</h1>
        </div>
        <nav className="flex-1 px-2 space-y-0.5">
          {navItems.map(({ href, label, icon: Icon, matches }) => {
            const targets = matches ?? [href];
            const isActive = href === "/"
              ? location === "/"
              : targets.some((p) => location.startsWith(p));
            return (
              <Link key={href} href={href}>
                <span className={cn(
                  "flex items-center gap-3 px-3 py-2.5 rounded text-sm cursor-pointer transition-colors",
                  isActive ? "bg-white/8 text-white" : "text-gray-400 hover:text-white hover:bg-white/5"
                )}>
                  <Icon size={16} className={isActive ? "text-white" : "text-gray-500"} />
                  {label}
                </span>
              </Link>
            );
          })}
        </nav>
      </aside>

      <div className="flex-1 flex flex-col overflow-hidden">
        <header className="h-10 flex items-center justify-end gap-4 px-6 border-b border-white/5 bg-[#0b0f1a] flex-shrink-0">
          <RefreshingIndicator />
          <div className="flex items-center gap-2 text-xs">
            <span className="w-2 h-2 rounded-full bg-emerald-400" />
            <span className="text-white">{currentSession} Session</span>
          </div>
        </header>
        <main className="flex-1 overflow-y-auto p-6">{children}</main>
      </div>
    </div>
  );
}
