import {
  createRootRoute,
  Link,
  Outlet,
  useLocation,
  HeadContent,
  Scripts,
} from "@tanstack/react-router";
import { useState, useEffect, useCallback, useRef } from "react";
import {
  Zap,
  TrendingUp,
  Briefcase,
  BookOpen,
  UserCheck,
  Shield,
  Clock,
  Radio,
} from "lucide-react";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "CapitalGuard | Unbreachable Risk" },
    ],
    scripts: [{ src: "https://cdn.tailwindcss.com" }],
  }),
  component: RootDocument,
});

type ApiFeedState = "checking" | "connected" | "offline" | "error";

interface FeedStatusResponse {
  status?: string;
  message?: string;
}

const STATUS_TIMEOUT_MS = 10_000;

function isMarketPollingWindow(now: Date = new Date()): boolean {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Kolkata",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(now);

    const weekday = parts.find((p) => p.type === "weekday")?.value ?? "";
    if (weekday === "Sat" || weekday === "Sun") return false;

    const hour = Number(parts.find((p) => p.type === "hour")?.value);
    const minute = Number(parts.find((p) => p.type === "minute")?.value);
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) return true;

    const mins = hour * 60 + minute;
    // Mon-Fri 09:14 IST to 15:46 IST (continuous session + Closing Auction Session)
    return mins >= 9 * 60 + 14 && mins <= 15 * 60 + 46;
  } catch {
    return true;
  }
}

function RootDocument() {
  const location = useLocation();
  const [istTime, setIstTime] = useState<string>("");
  const [inMarketHours, setInMarketHours] = useState<boolean>(false);
  const [apiState, setApiState] = useState<ApiFeedState>("checking");
  const [statusNote, setStatusNote] = useState<string>("");
  const [logoFailed, setLogoFailed] = useState<boolean>(false);

  const isMountedRef = useRef<boolean>(false);
  const checkControllerRef = useRef<AbortController | null>(null);

  const checkApiStatus = useCallback(async () => {
    checkControllerRef.current?.abort();

    const controller = new AbortController();
    checkControllerRef.current = controller;
    let timedOut = false;

    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, STATUS_TIMEOUT_MS);

    if (isMountedRef.current) {
      setApiState("checking");
      setStatusNote("");
    }

    try {
      const response = await fetch("/api/public/market-feed?nse=99926000", {
        signal: controller.signal,
      });
      const data = (await response.json().catch(() => ({}))) as FeedStatusResponse;

      if (!isMountedRef.current || checkControllerRef.current !== controller) return;

      if (!response.ok) {
        setApiState("error");
        setStatusNote(data.message || `HTTP ${response.status}`);
        return;
      }

      if (data.status === "FALLBACK_OFFLINE") {
        setApiState("offline");
        setStatusNote("SmartAPI keys missing");
      } else if (data.status === "LIVE_CONNECTED") {
        setApiState("connected");
        setStatusNote("");
      } else if (data.status === "NO_DATA") {
        setApiState("connected");
        setStatusNote("Auth OK • no quote data");
      } else {
        setApiState("error");
        setStatusNote(data.message || "Feed unavailable");
      }
    } catch {
      if (!isMountedRef.current || checkControllerRef.current !== controller) return;
      if (controller.signal.aborted && !timedOut) return;

      setApiState("error");
      setStatusNote(timedOut ? "Request timed out" : "Unable to reach server");
    } finally {
      window.clearTimeout(timeoutId);
      if (checkControllerRef.current === controller) {
        checkControllerRef.current = null;
      }
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    void checkApiStatus();

    return () => {
      isMountedRef.current = false;
      checkControllerRef.current?.abort();
      checkControllerRef.current = null;
    };
  }, [checkApiStatus]);

  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      const options: Intl.DateTimeFormatOptions = {
        timeZone: "Asia/Kolkata",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: true,
      };
      setIstTime(new Intl.DateTimeFormat("en-IN", options).format(now));
      setInMarketHours(isMarketPollingWindow(now));
    };

    updateTime();
    const interval = window.setInterval(updateTime, 1000);
    return () => window.clearInterval(interval);
  }, []);

  const navLinks = [
    { name: "F&O Arena", to: "/arena", icon: Zap, color: "text-amber-400" },
    { name: "Equity Delivery", to: "/equity", icon: TrendingUp, color: "text-emerald-400" },
    { name: "Unified Positions", to: "/position", icon: Briefcase, color: "text-blue-400" },
    { name: "Trade Journal", to: "/journal", icon: BookOpen, color: "text-purple-400" },
    { name: "Profile & Broker", to: "/profile", icon: UserCheck, color: "text-slate-300" },
  ];

  let badgeLabel = "Checking...";
  let badgeClass = "text-slate-300 bg-slate-800 border-slate-700";
  let pulseIcon = false;
  let helperText = "Verifying SmartAPI session";

  if (apiState === "connected" && inMarketHours) {
    badgeLabel = "Live";
    badgeClass = "text-emerald-400 bg-emerald-500/10 border-emerald-500/20";
    pulseIcon = true;
    helperText = statusNote || "Mon–Fri 9:14 AM–3:46 PM IST";
  } else if (apiState === "connected") {
    badgeLabel = "Market Closed";
    badgeClass = "text-slate-300 bg-slate-800 border-slate-600/70";
    pulseIcon = false;
    helperText = `${statusNote || "API connected"} • tap to re-check`;
  } else if (apiState === "offline" || apiState === "error") {
    badgeLabel = "Offline";
    badgeClass = "text-rose-400 bg-rose-500/10 border-rose-500/25";
    pulseIcon = false;
    helperText = `${statusNote || "Feed unavailable"} • tap to retry`;
  }

  return (
    <html lang="en">
      <head>
        <HeadContent />
        <style>{`
          body {
            margin: 0;
            background-color: #090d14;
            color: #f1f5f9;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          }
        `}</style>
      </head>
      <body className="bg-[#090d14] text-slate-100 min-h-screen">
        <div className="min-h-screen bg-[#090d14] text-slate-100 flex flex-col md:flex-row antialiased font-sans">
          {/* SIDEBAR */}
          <aside className="w-full md:w-64 bg-[#0c111c] border-r border-[#1a2336] flex flex-col justify-between p-4 shrink-0">
            <div className="space-y-6">
              {/* COMPACT LOGO */}
              <div className="flex items-center gap-3 px-1 py-1">
                <div className="w-10 h-10 min-w-[40px] min-h-[40px] rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center shrink-0 overflow-hidden">
                  {logoFailed ? (
                    <Shield className="w-5 h-5 text-amber-400" />
                  ) : (
                    <img
                      src="/logo.png"
                      alt="Logo"
                      className="w-full h-full object-cover"
                      onError={() => setLogoFailed(true)}
                    />
                  )}
                </div>
                <div>
                  <div className="font-black text-sm tracking-wider text-white">
                    CAPITALGUARD
                  </div>
                  <div className="text-[10px] font-bold uppercase tracking-widest text-amber-400">
                    Unbreachable Risk
                  </div>
                </div>
              </div>

              {/* NAVIGATION */}
              <nav className="space-y-1.5 pt-4">
                {navLinks.map((item) => {
                  const Icon = item.icon;
                  const isActive =
                    location.pathname === item.to ||
                    (item.to === "/arena" && location.pathname === "/");
                  return (
                    <Link
                      key={item.to}
                      to={item.to}
                      className={`flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs font-bold transition-all ${
                        isActive
                          ? "bg-amber-500 text-slate-950 font-black shadow-md shadow-amber-500/10"
                          : "text-slate-400 hover:text-white hover:bg-[#131a29]"
                      }`}
                    >
                      <Icon className={`w-4 h-4 ${isActive ? "text-slate-950" : item.color}`} />
                      <span>{item.name}</span>
                    </Link>
                  );
                })}
              </nav>
            </div>

            {/* FOOTER WIDGET */}
            <div className="pt-4 border-t border-[#182133] space-y-2">
              <div className="flex items-center justify-between text-[11px] font-bold text-slate-400">
                <span className="flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-amber-400" /> IST
                </span>
                <span className="font-mono text-slate-200">{istTime || "--:--:--"}</span>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10px] font-bold">
                  <span className="text-slate-400">Angel SmartAPI</span>
                  <button
                    type="button"
                    disabled={apiState === "checking"}
                    onClick={() => void checkApiStatus()}
                    title={helperText}
                    className={`flex items-center gap-1 px-2 py-0.5 rounded-full border transition-colors disabled:opacity-70 ${badgeClass}`}
                  >
                    <Radio className={`w-2.5 h-2.5 ${pulseIcon ? "animate-pulse" : ""}`} />
                    <span>{badgeLabel}</span>
                  </button>
                </div>
                <div className="text-[9px] text-slate-500 text-right">{helperText}</div>
              </div>
            </div>
          </aside>

          {/* MAIN VIEWPORT */}
          <main className="flex-1 overflow-y-auto p-4 md:p-8 bg-[#090d14]">
            <Outlet />
          </main>
        </div>
        <Scripts />
      </body>
    </html>
  );
}

export default RootDocument;
