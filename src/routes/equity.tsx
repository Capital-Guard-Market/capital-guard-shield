import { useState, useMemo, useEffect, useRef, useCallback } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  Search,
  LineChart,
  Wallet,
  ShieldCheck,
  Layers,
  ArrowUpRight,
  ArrowDownRight,
  CheckCircle,
  AlertTriangle,
  Plus,
  Minus,
  Lock,
  Loader2,
  RefreshCw,
} from "lucide-react";

export const Route = createFileRoute("/equity")({
  component: EquityInvestmentsComponent,
});

export interface EquityHolding {
  id: string;
  symbol: string;
  name: string;
  exchange: "NSE" | "BSE";
  qty: number;
  avgBuyPrice: number;
  currentPrice: number;
  totalInvested: number;
}

export interface EquityPortfolioState {
  availableCash: number;
  holdings: EquityHolding[];
}

interface CatalogStock {
  id: string;
  symbol: string;
  name: string;
  token: string;
  exchange: "NSE" | "BSE";
}

interface StockItem extends CatalogStock {
  price: number;
  prevClose: number;
  dayChangePct: number;
}

interface CatalogResponse {
  status?: string;
  message?: string;
  total?: number;
  nseCount?: number;
  bseCount?: number;
  matched?: number;
  truncated?: boolean;
  stocks?: CatalogStock[];
}

const EMPTY_STOCK: StockItem = {
  id: "",
  symbol: "",
  name: "",
  token: "",
  exchange: "NSE",
  price: 0,
  prevClose: 0,
  dayChangePct: 0,
};

const STORAGE_KEY = "capitalguard_equity_store_v2";
const SEARCH_LIMIT = 50;
const POLL_INTERVAL_MS = 4_000;

const DEFAULT_PORTFOLIO: EquityPortfolioState = {
  availableCash: 2500000,
  holdings: [
    {
      id: "HOLD-RELIANCE",
      symbol: "RELIANCE",
      name: "Reliance Industries Ltd",
      exchange: "NSE",
      qty: 150,
      avgBuyPrice: 2840.0,
      currentPrice: 2985.4,
      totalInvested: 426000,
    },
    {
      id: "HOLD-TCS",
      symbol: "TCS",
      name: "Tata Consultancy Services Ltd",
      exchange: "NSE",
      qty: 80,
      avgBuyPrice: 3950.0,
      currentPrice: 4210.0,
      totalInvested: 316000,
    },
  ],
};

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

function formatIstClock(date: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
    }).format(date);
  } catch {
    return "";
  }
}

function loadPortfolio(): EquityPortfolioState {
  if (typeof window === "undefined") {
    return { availableCash: 2500000, holdings: [] };
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PORTFOLIO;
    const parsed = JSON.parse(raw) as Partial<EquityPortfolioState>;
    const cash = Number(parsed.availableCash);
    if (!Number.isFinite(cash) || !Array.isArray(parsed.holdings)) {
      return DEFAULT_PORTFOLIO;
    }
    return { availableCash: cash, holdings: parsed.holdings };
  } catch {
    return DEFAULT_PORTFOLIO;
  }
}

function savePortfolio(state: EquityPortfolioState): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (error) {
    console.error("Failed to save equity portfolio:", error);
  }
}

export function EquityInvestmentsComponent() {
  const navigate = useNavigate();

  const [portfolio, setPortfolio] = useState<EquityPortfolioState>({
    availableCash: 2500000,
    holdings: [],
  });
  const [catalogStatus, setCatalogStatus] = useState<"loading" | "ready" | "error">("loading");
  const [catalogError, setCatalogError] = useState<string>("");
  const [catalogCounts, setCatalogCounts] = useState<{ total: number; nse: number; bse: number } | null>(null);
  const [reloadTick, setReloadTick] = useState<number>(0);

  const [quoteStatus, setQuoteStatus] = useState<"idle" | "loading" | "live" | "unavailable">("idle");
  const [quoteMessage, setQuoteMessage] = useState<string>("");
  const [pollingMode, setPollingMode] = useState<"active" | "hidden" | "closed" | "offline">("active");
  const [lastUpdated, setLastUpdated] = useState<string>("");
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);

  const [searchQuery, setSearchQuery] = useState<string>("");
  const [exchangeFilter, setExchangeFilter] = useState<"ALL" | "NSE" | "BSE">("ALL");
  const [searchResults, setSearchResults] = useState<CatalogStock[]>([]);
  const [searchLoading, setSearchLoading] = useState<boolean>(false);
  const [searchError, setSearchError] = useState<string>("");
  const [searchMeta, setSearchMeta] = useState<{ matched: number; truncated: boolean }>({
    matched: 0,
    truncated: false,
  });

  const [selectedStock, setSelectedStock] = useState<StockItem>(EMPTY_STOCK);
  const [orderSide, setOrderSide] = useState<"BUY" | "SELL">("BUY");
  const [sharesQtyInput, setSharesQtyInput] = useState<string>("10");
  const [tradingRowId, setTradingRowId] = useState<string | null>(null);
  const [notification, setNotification] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const notificationTimerRef = useRef<number | undefined>(undefined);
  const manualRefreshRef = useRef<(() => void) | null>(null);

  const showNotification = useCallback((type: "success" | "error", text: string) => {
    setNotification({ type, text });
    if (notificationTimerRef.current !== undefined) {
      window.clearTimeout(notificationTimerRef.current);
    }
    notificationTimerRef.current = window.setTimeout(() => {
      setNotification(null);
      notificationTimerRef.current = undefined;
    }, 4000);
  }, []);

  useEffect(() => {
    return () => {
      if (notificationTimerRef.current !== undefined) {
        window.clearTimeout(notificationTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setPortfolio(loadPortfolio());
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setCatalogStatus("loading");
    setCatalogError("");

    fetch("/api/public/equity-stocks?q=RELIANCE&exchange=NSE&limit=10", {
      signal: controller.signal,
    })
      .then(async (response) => {
        const data = (await response.json()) as CatalogResponse;
        if (!response.ok || data.status !== "OK") {
          throw new Error(data.message || "Stock catalog request failed.");
        }
        return data;
      })
      .then((data) => {
        const list = data.stocks ?? [];
        const total = typeof data.total === "number" ? data.total : list.length;
        const nse = typeof data.nseCount === "number" ? data.nseCount : 0;
        const bse = typeof data.bseCount === "number" ? data.bseCount : 0;
        setCatalogCounts({ total, nse, bse });

        const exactReliance = list.find((s) => s.symbol === "RELIANCE" && s.exchange === "NSE");
        const initial = exactReliance ?? list[0];
        if (initial) {
          setSelectedStock((prev) =>
            prev.id ? prev : { ...initial, price: 0, prevClose: 0, dayChangePct: 0 },
          );
        }
        setCatalogStatus("ready");
      })
      .catch((error: unknown) => {
        if (error instanceof Error && error.name === "AbortError") return;
        setCatalogStatus("error");
        setCatalogError(error instanceof Error ? error.message : "Stock catalog is temporarily unavailable.");
      });

    return () => controller.abort();
  }, [reloadTick]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchResults([]);
      setSearchError("");
      setSearchLoading(false);
      setSearchMeta({ matched: 0, truncated: false });
      return;
    }

    const controller = new AbortController();
    setSearchLoading(true);
    setSearchError("");

    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({
        q: trimmed,
        exchange: exchangeFilter,
        limit: String(SEARCH_LIMIT),
      });

      fetch(`/api/public/equity-stocks?${params.toString()}`, { signal: controller.signal })
        .then(async (response) => {
          const data = (await response.json()) as CatalogResponse;
          if (!response.ok || data.status !== "OK") {
            throw new Error(data.message || "Search failed.");
          }
          return data;
        })
        .then((data) => {
          const stocks = data.stocks ?? [];
          setSearchResults(stocks);
          setSearchMeta({
            matched: typeof data.matched === "number" ? data.matched : stocks.length,
            truncated: Boolean(data.truncated),
          });
          if (typeof data.total === "number") {
            setCatalogCounts({
              total: data.total,
              nse: typeof data.nseCount === "number" ? data.nseCount : 0,
              bse: typeof data.bseCount === "number" ? data.bseCount : 0,
            });
            setCatalogStatus("ready");
          }
          setSearchLoading(false);
        })
        .catch((error: unknown) => {
          if (error instanceof Error && error.name === "AbortError") return;
          setSearchResults([]);
          setSearchError(error instanceof Error ? error.message : "Unable to search stocks right now.");
          setSearchLoading(false);
        });
    }, 250);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchQuery, exchangeFilter]);

  const activeStockId = selectedStock.id;
  const activeExchange = selectedStock.exchange;
  const activeToken = selectedStock.token;
  const activeSymbol = selectedStock.symbol;

  useEffect(() => {
    if (!activeStockId || !activeToken) {
      manualRefreshRef.current = null;
      return;
    }

    let disposed = false;
    let inFlight = false;
    let timeoutId: number | undefined;
    let activeController: AbortController | undefined;

    setQuoteStatus("loading");
    setQuoteMessage("");
    setLastUpdated("");
    setPollingMode(document.hidden ? "hidden" : isMarketPollingWindow() ? "active" : "closed");

    const clearTimer = () => {
      if (timeoutId !== undefined) {
        window.clearTimeout(timeoutId);
        timeoutId = undefined;
      }
    };

    const scheduleNext = () => {
      clearTimer();
      if (disposed) return;
      if (document.hidden) {
        setPollingMode("hidden");
        return;
      }
      if (!isMarketPollingWindow()) {
        setPollingMode("closed");
        return;
      }
      setPollingMode("active");
      timeoutId = window.setTimeout(() => {
        void runFetch(false);
      }, POLL_INTERVAL_MS);
    };

    const runFetch = async (isManual: boolean) => {
      if (disposed || inFlight) return;
      clearTimer();
      inFlight = true;
      if (isManual) setIsRefreshing(true);

      const controller = new AbortController();
      activeController = controller;
      let stopPolling = false;

      try {
        const params = new URLSearchParams({ exchange: activeExchange, token: activeToken });
        const response = await fetch(`/api/public/market-feed?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Quote request failed.");

        const data = (await response.json()) as {
          status?: string;
          message?: string;
          quote?: { ltp?: number; changePercent?: number; close?: number } | null;
        };

        if (disposed || controller.signal.aborted) return;

        const rawLtp = Number(data.quote?.ltp);
        if (!data.quote || !Number.isFinite(rawLtp) || rawLtp <= 0) {
          setQuoteStatus("unavailable");
          if (data.status === "FALLBACK_OFFLINE") {
            setQuoteMessage("Angel One SmartAPI keys are not set in Vercel yet.");
            setPollingMode("offline");
            stopPolling = true;
          } else {
            setQuoteMessage(data.message || "Live quote unavailable right now.");
          }
          return;
        }

        const livePrice = rawLtp;
        const rawChangePct = Number(data.quote.changePercent ?? 0);
        const dayChangePct = Number.isFinite(rawChangePct) ? rawChangePct : 0;
        const rawClose = Number(data.quote.close);
        const prevClose = Number.isFinite(rawClose) && rawClose > 0 ? rawClose : 0;

        setSelectedStock((stock) =>
          stock.id === activeStockId ? { ...stock, price: livePrice, prevClose, dayChangePct } : stock,
        );

        setPortfolio((current) => {
          const hasHolding = current.holdings.some(
            (holding) => holding.symbol === activeSymbol && holding.exchange === activeExchange,
          );
          if (!hasHolding) return current;

          const updatedState: EquityPortfolioState = {
            ...current,
            holdings: current.holdings.map((holding) =>
              holding.symbol === activeSymbol && holding.exchange === activeExchange
                ? { ...holding, currentPrice: livePrice }
                : holding,
            ),
          };
          savePortfolio(updatedState);
          return updatedState;
        });

        setQuoteStatus("live");
        setQuoteMessage("");
        setLastUpdated(formatIstClock());
      } catch (error) {
        if (!disposed && !controller.signal.aborted && !(error instanceof Error && error.name === "AbortError")) {
          setQuoteStatus("unavailable");
          setQuoteMessage("Unable to reach the market quote server.");
        }
      } finally {
        if (activeController === controller) {
          inFlight = false;
          activeController = undefined;
        }
        if (isManual && !disposed) {
          setIsRefreshing(false);
        }
        if (!disposed && !controller.signal.aborted && !stopPolling) {
          scheduleNext();
        }
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        clearTimer();
        activeController?.abort();
        setPollingMode("hidden");
      } else if (isMarketPollingWindow()) {
        setPollingMode("active");
        void runFetch(false);
      } else {
        setPollingMode("closed");
      }
    };

    manualRefreshRef.current = () => {
      void runFetch(true);
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    // Fetch once immediately on open/change so the latest live or closing price shows even after hours.
    void runFetch(false);

    return () => {
      disposed = true;
      manualRefreshRef.current = null;
      clearTimer();
      activeController?.abort();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [activeStockId, activeExchange, activeToken, activeSymbol]);

  const totalInvested = useMemo(
    () => portfolio.holdings.reduce((acc, h) => acc + h.totalInvested, 0),
    [portfolio.holdings],
  );

  const currentMarketValue = useMemo(
    () => portfolio.holdings.reduce((acc, h) => acc + h.qty * h.currentPrice, 0),
    [portfolio.holdings],
  );

  const totalUnrealizedPnL = currentMarketValue - totalInvested;
  const totalPnLPct = totalInvested > 0 ? (totalUnrealizedPnL / totalInvested) * 100 : 0;
  const totalPortfolioWealth = portfolio.availableCash + currentMarketValue;

  const parsedQty = sharesQtyInput.trim() === "" ? NaN : Number(sharesQtyInput);
  const isQtyInvalid = !Number.isInteger(parsedQty) || parsedQty < 1;
  const validQty = isQtyInvalid ? 0 : parsedQty;

  const hasLivePrice = quoteStatus === "live" && selectedStock.price > 0;
  const selectedPriceLabel =
    selectedStock.price > 0
      ? `₹${selectedStock.price.toFixed(2)}`
      : quoteStatus === "loading"
        ? "Loading quote..."
        : "Quote unavailable";

  const totalOrderAmount = validQty * selectedStock.price;
  const existingHolding = portfolio.holdings.find(
    (h) => h.symbol === selectedStock.symbol && h.exchange === selectedStock.exchange,
  );

  const canBuy = Boolean(selectedStock.id) && hasLivePrice && !isQtyInvalid && portfolio.availableCash >= totalOrderAmount;
  const canSell = Boolean(selectedStock.id) && hasLivePrice && !isQtyInvalid && Boolean(existingHolding && existingHolding.qty >= validQty);

  const handleSelectStock = (stock: CatalogStock) => {
    setSelectedStock({ ...stock, price: 0, prevClose: 0, dayChangePct: 0 });
    setQuoteStatus("loading");
    setQuoteMessage("");
    setLastUpdated("");
    setSearchQuery("");
  };

  const handleTradeHolding = async (holding: EquityHolding) => {
    if (selectedStock.symbol === holding.symbol && selectedStock.exchange === holding.exchange && selectedStock.id) {
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    setTradingRowId(holding.id);
    try {
      const params = new URLSearchParams({ q: holding.symbol, exchange: holding.exchange, limit: "20" });
      const response = await fetch(`/api/public/equity-stocks?${params.toString()}`);
      const data = (await response.json()) as CatalogResponse;
      if (!response.ok || data.status !== "OK") {
        throw new Error(data.message || "Lookup failed.");
      }
      const list = data.stocks ?? [];
      const exact = list.find(
        (stock) => stock.symbol.toUpperCase() === holding.symbol.toUpperCase() && stock.exchange === holding.exchange,
      );
      if (!exact) {
        showNotification("error", `Could not find ${holding.symbol} (${holding.exchange}) in the current stock catalog.`);
        return;
      }
      handleSelectStock(exact);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (error) {
      showNotification("error", error instanceof Error ? error.message : "Failed to load stock details.");
    } finally {
      setTradingRowId(null);
    }
  };

  const handleExecuteCNCOrder = () => {
    if (!selectedStock.id || isQtyInvalid || !hasLivePrice) return;

    if (orderSide === "BUY") {
      if (!canBuy) return;
      let updatedHoldings: EquityHolding[];
      if (existingHolding) {
        const newQty = existingHolding.qty + validQty;
        const newInvested = existingHolding.totalInvested + totalOrderAmount;
        const newAvg = newInvested / newQty;
        updatedHoldings = portfolio.holdings.map((h) =>
          h.symbol === selectedStock.symbol && h.exchange === selectedStock.exchange
            ? { ...h, qty: newQty, avgBuyPrice: newAvg, totalInvested: newInvested, currentPrice: selectedStock.price }
            : h,
        );
      } else {
        const newHolding: EquityHolding = {
          id: `HOLD-${selectedStock.exchange}_${selectedStock.symbol}_${Date.now()}`,
          symbol: selectedStock.symbol,
          name: selectedStock.name,
          exchange: selectedStock.exchange,
          qty: validQty,
          avgBuyPrice: selectedStock.price,
          currentPrice: selectedStock.price,
          totalInvested: totalOrderAmount,
        };
        updatedHoldings = [newHolding, ...portfolio.holdings];
      }
      const updatedState: EquityPortfolioState = {
        availableCash: portfolio.availableCash - totalOrderAmount,
        holdings: updatedHoldings,
      };
      savePortfolio(updatedState);
      setPortfolio(updatedState);
      showNotification(
        "success",
        `Bought ${validQty} ${validQty === 1 ? "share" : "shares"} of ${selectedStock.symbol} on ${selectedStock.exchange} @ ₹${selectedStock.price.toFixed(2)} (CNC Market)`,
      );
    } else {
      if (!canSell || !existingHolding) return;
      let updatedHoldings: EquityHolding[];
      if (existingHolding.qty === validQty) {
        updatedHoldings = portfolio.holdings.filter(
          (h) => !(h.symbol === selectedStock.symbol && h.exchange === selectedStock.exchange),
        );
      } else {
        const remainingQty = existingHolding.qty - validQty;
        const remainingInvested = remainingQty * existingHolding.avgBuyPrice;
        updatedHoldings = portfolio.holdings.map((h) =>
          h.symbol === selectedStock.symbol && h.exchange === selectedStock.exchange
            ? { ...h, qty: remainingQty, totalInvested: remainingInvested, currentPrice: selectedStock.price }
            : h,
        );
      }
      const updatedState: EquityPortfolioState = {
        availableCash: portfolio.availableCash + totalOrderAmount,
        holdings: updatedHoldings,
      };
      savePortfolio(updatedState);
      setPortfolio(updatedState);
      showNotification(
        "success",
        `Sold ${validQty} ${validQty === 1 ? "share" : "shares"} of ${selectedStock.symbol} on ${selectedStock.exchange} @ ₹${selectedStock.price.toFixed(2)} (CNC Market)`,
      );
    }
  };

  const adjustQty = (delta: number) => {
    const base = isQtyInvalid ? 1 : parsedQty;
    setSharesQtyInput(String(Math.max(1, base + delta)));
  };

  const pollingLabel =
    pollingMode === "active"
      ? "Live · 4s"
      : pollingMode === "hidden"
        ? "Paused (tab hidden)"
        : pollingMode === "closed"
          ? "Market closed"
          : "SmartAPI offline";

  const pollingBadgeClass =
    pollingMode === "active"
      ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/30"
      : pollingMode === "offline"
        ? "bg-rose-500/10 text-rose-400 border-rose-500/30"
        : "bg-slate-800 text-slate-300 border-slate-700";

  return (
    <div className="max-w-7xl mx-auto space-y-5 pb-12 text-slate-100">
      <header className="flex flex-wrap items-center justify-between gap-4 p-5 rounded-2xl bg-[#151a23] border border-[#22283a] shadow-lg">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-400">
            <LineChart className="w-4 h-4" />
            <span>Equity Investments Realm (NSE &amp; BSE Cash Delivery)</span>
          </div>
          <div className="text-xl md:text-2xl font-black text-white flex items-baseline gap-2">
            <span>₹{totalPortfolioWealth.toLocaleString("en-IN", { maximumFractionDigits: 0 })}</span>
            <span className="text-slate-500 text-xs font-normal">Total Net Worth</span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => navigate({ to: "/arena" })}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black transition-colors shadow-md shadow-amber-500/20"
        >
          <Layers className="w-3.5 h-3.5" />
          <span>Go to F&amp;O Arena</span>
        </button>
      </header>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="p-4 rounded-2xl bg-[#151a23] border border-[#22283a] space-y-1">
          <span className="text-[11px] text-slate-400 uppercase font-semibold">Total Invested</span>
          <div className="text-lg font-black font-mono text-white">
            ₹{totalInvested.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-[#151a23] border border-[#22283a] space-y-1">
          <span className="text-[11px] text-slate-400 uppercase font-semibold">Current Value</span>
          <div className="text-lg font-black font-mono text-white">
            ₹{currentMarketValue.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-[#151a23] border border-[#22283a] space-y-1">
          <span className="text-[11px] text-slate-400 uppercase font-semibold">Unrealized Returns</span>
          <div className={`text-lg font-black font-mono flex items-center gap-1 ${totalUnrealizedPnL >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
            {totalUnrealizedPnL >= 0 ? <ArrowUpRight className="w-4 h-4" /> : <ArrowDownRight className="w-4 h-4" />}
            <span>
              {totalUnrealizedPnL >= 0
                ? `+₹${totalUnrealizedPnL.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`
                : `-₹${Math.abs(totalUnrealizedPnL).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`}
            </span>
            <span className="text-xs font-normal">({totalPnLPct.toFixed(2)}%)</span>
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-[#151a23] border border-[#22283a] space-y-1">
          <span className="text-[11px] text-slate-400 uppercase font-semibold flex items-center gap-1">
            <Wallet className="w-3 h-3 text-amber-400" /> Segregated Cash
          </span>
          <div className="text-lg font-black font-mono text-amber-400">
            ₹{portfolio.availableCash.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
          </div>
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex rounded-xl bg-[#151a23] border border-[#22283a] p-1 text-xs">
            {(["ALL", "NSE", "BSE"] as const).map((exch) => (
              <button
                key={exch}
                type="button"
                onClick={() => setExchangeFilter(exch)}
                className={`px-3 py-1 rounded-lg font-bold transition-all ${
                  exchangeFilter === exch ? "bg-emerald-500 text-slate-950 font-black shadow" : "text-slate-400 hover:text-white"
                }`}
              >
                {exch}
              </button>
            ))}
          </div>

          <div className={`text-xs flex items-center gap-2 ${catalogStatus === "error" ? "text-rose-400" : "text-slate-400"}`} role="status">
            {catalogStatus === "loading" && <span>Connecting to NSE &amp; BSE catalog...</span>}
            {catalogStatus === "error" && (
              <>
                <span>{catalogError || "Stock catalog unavailable."}</span>
                <button
                  type="button"
                  onClick={() => setReloadTick((n) => n + 1)}
                  className="px-2 py-0.5 rounded bg-[#252f42] text-slate-200 hover:text-white font-bold"
                >
                  Retry
                </button>
              </>
            )}
            {catalogStatus === "ready" && catalogCounts && (
              <span>
                {catalogCounts.total.toLocaleString("en-IN")} stocks searchable
                {catalogCounts.nse > 0 || catalogCounts.bse > 0
                  ? ` (${catalogCounts.nse.toLocaleString("en-IN")} NSE • ${catalogCounts.bse.toLocaleString("en-IN")} BSE)`
                  : ""}
              </span>
            )}
          </div>
        </div>

        <div className="relative">
          <div className="flex items-center bg-[#151a23] border border-[#22283a] focus-within:border-emerald-500 rounded-2xl px-4 py-3 shadow-md transition-all">
            {searchLoading ? (
              <Loader2 className="w-5 h-5 text-emerald-400 mr-3 shrink-0 animate-spin" />
            ) : (
              <Search className="w-5 h-5 text-slate-400 mr-3 shrink-0" />
            )}
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search any NSE or BSE stock symbol or company name..."
              className="w-full bg-transparent text-sm text-white placeholder-slate-500 font-medium focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="text-xs text-slate-400 hover:text-white px-2 py-0.5 rounded-lg bg-[#252f42]"
              >
                Clear
              </button>
            )}
          </div>

          {searchQuery.trim().length > 0 && (
            <div className="absolute z-30 left-0 right-0 mt-2 bg-[#151a23] border border-[#2c354a] rounded-2xl shadow-2xl overflow-hidden max-h-80 overflow-y-auto">
              {searchLoading ? (
                <div className="p-4 text-center text-xs text-slate-400">
                  Searching {exchangeFilter} listings for &ldquo;{searchQuery.trim()}&rdquo;...
                </div>
              ) : searchError ? (
                <div className="p-4 text-center text-xs text-rose-400">{searchError}</div>
              ) : searchResults.length === 0 ? (
                <div className="p-4 text-center text-xs text-slate-400">
                  No stocks found matching &ldquo;{searchQuery.trim()}&rdquo; on {exchangeFilter}.
                </div>
              ) : (
                <>
                  {searchMeta.truncated && (
                    <div className="px-3.5 py-2 text-[11px] text-amber-300 bg-amber-500/10 border-b border-[#1f2638]">
                      Showing top {searchResults.length} of {searchMeta.matched.toLocaleString("en-IN")} matches — type more letters to narrow results.
                    </div>
                  )}
                  {searchResults.map((stock) => (
                    <button
                      key={stock.id}
                      type="button"
                      onClick={() => handleSelectStock(stock)}
                      className="w-full text-left p-3.5 hover:bg-[#1f2638] cursor-pointer flex justify-between items-center border-b border-[#1f2638] last:border-none transition-colors"
                    >
                      <div className="flex items-center gap-3">
                        <span className={`px-2 py-0.5 rounded text-[10px] font-black font-mono ${stock.exchange === "NSE" ? "bg-blue-500/20 text-blue-400 border border-blue-500/30" : "bg-purple-500/20 text-purple-400 border border-purple-500/30"}`}>
                          {stock.exchange}
                        </span>
                        <div>
                          <div className="text-xs font-black text-white">{stock.symbol}</div>
                          <div className="text-[11px] text-slate-400">{stock.name}</div>
                        </div>
                      </div>
                      <div className="text-[11px] font-bold text-slate-400">Select for live quote</div>
                    </button>
                  ))}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {notification && (
        <div className={`flex items-center gap-2 p-3 rounded-xl border text-xs font-bold ${notification.type === "success" ? "bg-emerald-950/60 border-emerald-500/60 text-emerald-300" : "bg-rose-950/60 border-rose-500/60 text-rose-300"}`}>
          {notification.type === "success" ? <CheckCircle className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
          <span>{notification.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 bg-[#151a23] border border-[#22283a] rounded-2xl p-5 space-y-6 flex flex-col justify-between">
          <div>
            <div className="flex flex-wrap justify-between items-start gap-3 border-b border-[#22283a] pb-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className={`px-2 py-0.5 rounded text-[10px] font-black font-mono ${selectedStock.exchange === "NSE" ? "bg-blue-500/20 text-blue-400" : "bg-purple-500/20 text-purple-400"}`}>
                    {selectedStock.exchange}
                  </span>
                  <span className="text-xs font-bold text-slate-400 font-mono">
                    Token: {selectedStock.token || "—"}
                  </span>
                </div>
                <h2 className="text-2xl font-black text-white mt-1">
                  {selectedStock.name || (catalogStatus === "loading" ? "Loading stock catalog..." : "Select a stock")}
                </h2>
                <span className="text-xs font-bold text-slate-300 font-mono">
                  {selectedStock.symbol ? `Symbol: ${selectedStock.symbol}` : "Search to select an NSE or BSE listing"}
                </span>
              </div>

              <div className="text-right space-y-1">
                <div className="text-2xl font-black text-emerald-400 font-mono">{selectedPriceLabel}</div>
                <div className={`text-xs font-bold ${selectedStock.price > 0 ? (selectedStock.dayChangePct >= 0 ? "text-emerald-400" : "text-rose-400") : "text-slate-400"}`}>
                  {selectedStock.price > 0
                    ? `${selectedStock.dayChangePct >= 0 ? "+" : ""}${selectedStock.dayChangePct.toFixed(2)}% Today`
                    : quoteStatus === "loading"
                      ? "Fetching quote..."
                      : quoteStatus === "unavailable"
                        ? quoteMessage || "Live quote unavailable"
                        : "Select a stock"}
                </div>
                {selectedStock.prevClose > 0 && (
                  <div className="text-[11px] font-mono text-slate-400">
                    Prev Close: ₹{selectedStock.prevClose.toFixed(2)}
                  </div>
                )}
                {selectedStock.id && (
                  <div className="flex items-center justify-end gap-1.5 pt-0.5">
                    <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${pollingBadgeClass}`}>
                      {pollingLabel}
                    </span>
                    <button
                      type="button"
                      onClick={() => manualRefreshRef.current?.()}
                      disabled={isRefreshing}
                      title="Refresh quote now"
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#1f2638] hover:bg-[#2a344c] disabled:opacity-60 text-[10px] font-bold text-slate-200 transition-colors"
                    >
                      <RefreshCw className={`w-2.5 h-2.5 ${isRefreshing ? "animate-spin" : ""}`} />
                      <span>Refresh</span>
                    </button>
                  </div>
                )}
                {lastUpdated && (
                  <div className="text-[10px] font-mono text-slate-500">Updated {lastUpdated} IST</div>
                )}
              </div>
            </div>

            {quoteStatus === "unavailable" && quoteMessage && (
              <div className="mt-4 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>{quoteMessage}</span>
              </div>
            )}

            <div className="my-6 p-4 rounded-2xl bg-[#0f141d] border border-[#1f2638] space-y-2">
              <span className="text-[11px] font-bold text-slate-400 uppercase">Portfolio Position</span>
              <div className="grid grid-cols-3 gap-2 pt-1 text-xs">
                <div>
                  <span className="text-slate-500">Shares Owned:</span>
                  <div className="font-bold text-white font-mono">{existingHolding ? existingHolding.qty : 0} Qty</div>
                </div>
                <div>
                  <span className="text-slate-500">Avg Buy Price:</span>
                  <div className="font-bold text-white font-mono">
                    {existingHolding ? `₹${existingHolding.avgBuyPrice.toFixed(2)}` : "—"}
                  </div>
                </div>
                <div>
                  <span className="text-slate-500">Invested:</span>
                  <div className="font-bold text-white font-mono">
                    {existingHolding ? `₹${existingHolding.totalInvested.toLocaleString("en-IN", { maximumFractionDigits: 0 })}` : "₹0"}
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3 p-3.5 rounded-xl bg-[#101622] border border-[#1e273a] text-xs text-slate-400">
            <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
            <span>100% Cash Delivery (CNC). Ring-fenced from F&amp;O margin. Never subject to 3:15 PM liquidation.</span>
          </div>
        </div>

        <div className="lg:col-span-5 bg-[#151a23] border border-[#22283a] rounded-2xl p-5 space-y-4">
          <div className="flex justify-between items-center border-b border-[#22283a] pb-3">
            <div className="flex items-center gap-2">
              <span className="text-xs font-black uppercase tracking-wider text-slate-300">CNC Delivery Ticket</span>
              <span className="inline-flex items-center gap-1 text-[9px] font-black uppercase px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                <Lock className="w-2.5 h-2.5" /> Market Only
              </span>
            </div>
            <span className="text-sm font-black font-mono text-emerald-400">{selectedPriceLabel}</span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setOrderSide("BUY")}
              className={`py-2.5 rounded-xl font-bold text-xs uppercase ${orderSide === "BUY" ? "bg-emerald-500 text-slate-950 font-black" : "bg-[#1c2331] text-slate-400"}`}
            >
              Buy Delivery
            </button>
            <button
              type="button"
              onClick={() => setOrderSide("SELL")}
              className={`py-2.5 rounded-xl font-bold text-xs uppercase ${orderSide === "SELL" ? "bg-rose-500 text-white font-black" : "bg-[#1c2331] text-slate-400"}`}
            >
              Sell Holding
            </button>
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between text-xs text-slate-400">
              <span>Quantity (Shares)</span>
              <span className="font-mono text-white">
                {selectedStock.symbol ? `${selectedStock.symbol} (${selectedStock.exchange})` : "—"}
              </span>
            </div>
            <div className="flex items-center bg-[#0f141d] border border-[#22283a] rounded-xl p-1">
              <button
                type="button"
                onClick={() => adjustQty(-5)}
                className="w-10 h-8 flex items-center justify-center rounded-lg bg-[#1a2130] text-white"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <input
                type="number"
                min={1}
                step={1}
                value={sharesQtyInput}
                onChange={(e) => setSharesQtyInput(e.target.value)}
                className={`w-full text-center bg-transparent font-bold font-mono text-sm focus:outline-none ${isQtyInvalid ? "text-rose-400" : "text-white"}`}
              />
              <button
                type="button"
                onClick={() => adjustQty(5)}
                className="w-10 h-8 flex items-center justify-center rounded-lg bg-[#1a2130] text-white"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
            {isQtyInvalid && (
              <div className="text-[10px] font-bold text-rose-400">Enter a whole number of shares (1 or more).</div>
            )}
          </div>

          <div className="space-y-2 pt-2 text-xs border-t border-[#22283a]">
            <div className="flex justify-between">
              <span className="text-slate-400">Entry Price (Locked LTP):</span>
              <span className="text-white font-bold font-mono">{selectedPriceLabel}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Capital Required:</span>
              <span className="text-white font-black font-mono text-sm">
                {hasLivePrice && !isQtyInvalid ? `₹${totalOrderAmount.toLocaleString("en-IN", { maximumFractionDigits: 0 })}` : "—"}
              </span>
            </div>
            <div className="flex justify-between text-[11px] text-slate-400">
              <span>Available Cash:</span>
              <span className="font-mono text-amber-400">
                ₹{portfolio.availableCash.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
              </span>
            </div>
            <div className="text-[10px] text-slate-500">
              Manual price input is disabled. Orders execute at the live market price.
            </div>
          </div>

          <button
            type="button"
            disabled={orderSide === "BUY" ? !canBuy : !canSell}
            onClick={handleExecuteCNCOrder}
            className={`w-full py-3.5 rounded-xl font-black text-xs uppercase tracking-wider flex items-center justify-center gap-2 transition-transform active:scale-[0.98] ${
              orderSide === "BUY"
                ? canBuy
                  ? "bg-emerald-500 text-slate-950 shadow-lg shadow-emerald-500/20"
                  : "bg-slate-800 text-slate-500 cursor-not-allowed border border-slate-700"
                : canSell
                  ? "bg-rose-500 text-white shadow-lg shadow-rose-500/20"
                  : "bg-slate-800 text-slate-500 cursor-not-allowed border border-slate-700"
            }`}
          >
            {orderSide === "BUY"
              ? canBuy
                ? `Buy ${validQty} Shares of ${selectedStock.symbol} (${selectedStock.exchange})`
                : !hasLivePrice
                  ? quoteStatus === "loading"
                    ? "Loading live quote..."
                    : "Live quote unavailable"
                  : isQtyInvalid
                    ? "Enter Valid Quantity"
                    : "Insufficient Cash Balance"
              : canSell
                ? `Sell ${validQty} Shares of ${selectedStock.symbol} (${selectedStock.exchange})`
                : !hasLivePrice
                  ? quoteStatus === "loading"
                    ? "Loading live quote..."
                    : "Live quote unavailable"
                  : isQtyInvalid
                    ? "Enter Valid Quantity"
                    : "Insufficient Holding Qty"}
          </button>
        </div>
      </div>

      <div className="bg-[#151a23] border border-[#22283a] rounded-2xl p-5 space-y-4 shadow-xl">
        <div className="flex flex-wrap justify-between items-center gap-2 border-b border-[#22283a] pb-3">
          <div>
            <h3 className="text-sm font-black text-white uppercase tracking-wider">
              Portfolio Holdings ({portfolio.holdings.length})
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Click Trade on any holding to fetch its latest Angel One quote.
            </p>
          </div>
          <span className="text-xs font-mono font-bold text-slate-400">
            Total Invested: ₹{totalInvested.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
          </span>
        </div>

        {portfolio.holdings.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500">
            No stock holdings yet. Use the search bar above to find and buy delivery shares across NSE &amp; BSE.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-slate-400 border-b border-[#1f2638]">
                  <th className="pb-2">Stock</th>
                  <th className="pb-2">Exch</th>
                  <th className="pb-2">Qty</th>
                  <th className="pb-2">Avg Buy</th>
                  <th className="pb-2">LTP</th>
                  <th className="pb-2">Current Val</th>
                  <th className="pb-2">Total P&amp;L</th>
                  <th className="pb-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1f2638]">
                {portfolio.holdings.map((h) => {
                  const pnl = h.qty * h.currentPrice - h.totalInvested;
                  const pnlPct = h.totalInvested > 0 ? (pnl / h.totalInvested) * 100 : 0;

                  return (
                    <tr key={h.id} className="text-white font-mono">
                      <td className="py-3 font-bold">
                        <div>{h.symbol}</div>
                        <div className="text-[10px] text-slate-400 font-normal">{h.name}</div>
                      </td>
                      <td className="py-3">
                        <span className="px-1.5 py-0.5 rounded text-[10px] bg-slate-800 text-slate-300 font-bold">
                          {h.exchange}
                        </span>
                      </td>
                      <td className="py-3 font-bold">{h.qty}</td>
                      <td className="py-3">₹{h.avgBuyPrice.toFixed(2)}</td>
                      <td className="py-3 text-emerald-400">₹{h.currentPrice.toFixed(2)}</td>
                      <td className="py-3">
                        ₹{(h.qty * h.currentPrice).toLocaleString("en-IN", { maximumFractionDigits: 0 })}
                      </td>
                      <td className={`py-3 font-black ${pnl >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                        {pnl >= 0 ? `+₹${pnl.toFixed(0)}` : `-₹${Math.abs(pnl).toFixed(0)}`} ({pnlPct >= 0 ? `+${pnlPct.toFixed(1)}%` : `${pnlPct.toFixed(1)}%`})
                      </td>
                      <td className="py-3 text-right">
                        <button
                          type="button"
                          disabled={tradingRowId === h.id}
                          onClick={() => void handleTradeHolding(h)}
                          className="px-2.5 py-1 rounded-lg bg-[#252f42] hover:bg-emerald-600 disabled:opacity-60 text-slate-200 hover:text-white text-[11px] font-bold transition-colors"
                        >
                          {tradingRowId === h.id ? "Loading..." : "Trade"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export default EquityInvestmentsComponent;
