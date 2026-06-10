import { Switch, Route, Router as WouterRouter } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/not-found";
import Dashboard from "@/pages/dashboard";
import Pairs from "@/pages/pairs";
import Zones from "@/pages/zones";
import SignalsAlerts from "@/pages/signals-alerts";
import Journal from "@/pages/journal";
import PaperBot from "@/pages/paper-bot";
import Settings from "@/pages/settings";
import { AppLayout } from "@/components/layout/app-layout";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
      staleTime: 30000,
    },
  },
});

function Router() {
  return (
    <AppLayout>
      <Switch>
        <Route path="/" component={Dashboard} />
        <Route path="/pairs" component={Pairs} />
        <Route path="/zones" component={Zones} />
        <Route path="/signals" component={SignalsAlerts} />
        <Route path="/alerts" component={SignalsAlerts} />
        <Route path="/journal" component={Journal} />
        <Route path="/paper-bot" component={PaperBot} />
        <Route path="/settings" component={Settings} />
        <Route component={NotFound} />
      </Switch>
    </AppLayout>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={150}>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
          <Router />
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
