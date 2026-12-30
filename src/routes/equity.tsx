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
  dayChangePct: 0,
};

const STORAGE_KEY = "capitalguard_equity_store_v2";
const SEARCH_LIMIT = 50;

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
    return {
      availableCash: cash,
      holdings: parsed.holdings,
    };
  } catch {
    return DEFAULT_PORTFOLIO;
  }
}

function savePortfolio(state: EquityPortfolioState) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (error) {
    console.error("Failed to save equity portfolio:", error);
  }
}

export function EquityInvestmentsComponent() {
  const navigate = useNavigate();

  // Deterministic empty initial state prevents TanStack Start hydration mismatch
  const [portfolio, setPortfolio] = useState<EquityPortfolioState>({
    availableCash: 2500000,
    holdings: [],
  });
  const [catalogStatus, setCatalogStatus] = useState<"loading" | "ready" | "error">("loading");
  const [catalogError, setCatalogError] = useState<string>("");
  const [catalogCounts, setCatalogCounts] = useState<{
    total: number;
    nse: number;
    bse: number;
  } | null>(null);
  const [reloadTick, setReloadTick] = useState<number>(0);

  const [quoteStatus, setQuoteStatus] = useState<"idle" | "loading" | "live" | "unavailable">("idle");
  const [quoteMessage, setQuoteMessage] = useState<string>("");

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
  const [notification, setNotification] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const notificationTimerRef = useRef<number | undefined>(undefined);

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

  // Load saved portfolio safely on client mount
  useEffect(() => {
    setPortfolio(loadPortfolio());
  }, []);

  // Initial small server query: retrieves total NSE/BSE counts + picks a valid default stock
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

        const exactReliance = list.find(
          (stock) => stock.symbol === "RELIANCE" && stock.exchange === "NSE",
        );
        const initial = exactReliance ?? list[0];
        if (initial) {
          setSelectedStock((prev) =>
            prev.id ? prev : { ...initial, price: 0, dayChangePct: 0 },
          );
        }
        setCatalogStatus("ready");
      })
      .catch((error: unknown) => {
        if (error instanceof Error && error.name === "AbortError") return;
        setCatalogStatus("error");
        setCatalogError(
          error instanceof Error ? error.message : "Stock catalog is temporarily unavailable.",
        );
      });

    return () => controller.abort();
  }, [reloadTick]);

  // Debounced server-side search across the entire NSE & BSE master catalog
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

      fetch(`/api/public/equity-stocks?${params.toString()}`, {
        signal: controller.signal,
      })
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
          setSearchError(
            error instanceof Error ? error.message : "Unable to search stocks right now.",
          );
          setSearchLoading(false);
        });
    }, 250);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchQuery, exchangeFilter]);

  // Live quote polling strictly for the currently selected stock
  const activeStockId = selectedStock.id;
  const activeExchange = selectedStock.exchange;
  const activeToken = selectedStock.token;
  const activeSymbol = selectedStock.symbol;

  useEffect(() => {
    if (!activeIdOrEmpty(activeStockId, activeToken)) return;

    let isCurrent = true;
    const controller = new AbortController();
    setQuoteStatus("loading");
    setQuoteMessage("");

    const updateQuote = async () => {
      try {
        const params = new URLSearchParams({
          exchange: activeExchange,
          token: activeToken,
        });
        const response = await fetch(`/api/public/market-feed?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Quote request failed.");

        const data = (await response.json()) as {
          status?: string;
          message?: string;
          quote?: { ltp?: number; changePercent?: number } | null;
        };

        const rawLtp = Number(data.quote?.ltp);
        if (!isCurrent) return;

        if (!data.quote || !Number.isFinite(rawLtp) || rawLtp <= 0) {
          setQuoteStatus("unavailable");
          setQuoteMessage(
            data.status === "FALLBACK_OFFLINE"
              ? "Angel One SmartAPI keys are not set in Vercel yet."
              : data.message || "Live quote unavailable right now.",
          );
          return;
        }

        const livePrice = rawLtp;
        const changePct = Number(data.quote.changePercent ?? 0);

        setSelectedStock((stock) =>
          stock.id === activeStockId
            ? {
                ...stock,
                price: livePrice,
                dayChangePct: Number.isFinite(changePct) ? changePct : 0,
              }
            : stock,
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
      } catch (error) {
        if (isCurrent && !(error instanceof Error && error.name === "AbortError")) {
          setQuoteStatus("unavailable");
          setQuoteMessage("Unable to reach the market quote server.");
        }
      }
    };

    void updateQuote();
    const interval = window.setInterval(updateQuote, 15_000);

    return () => {
      isCurrent = false;
      controller.abort();
      window.clearInterval(interval);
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

  const canBuy =
    Boolean(selectedStock.id) &&
    hasLivePrice &&
    !isQtyInvalid &&
    portfolio.availableCash >= totalOrderAmount;

  const canSell =
    Boolean(selectedStock.id) &&
    hasLivePrice &&
    !isQtyInvalid &&
    Boolean(existingHolding && existingHolding.qty >= validQty);

  const handleSelectStock = (stock: CatalogStock) => {
    setSelectedStock({ ...stock, price: 0, dayChangePct: 0 });
    setQuoteStatus("loading");
    setQuoteMessage("");
    setSearchQuery("");
  };

  const handleTradeHolding = async (holding: EquityHolding) => {
    if (
      selectedStock.symbol === holding.symbol &&
      selectedStock.exchange === holding.exchange &&
      selectedStock.id
    ) {
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    setTradingRowId(holding.id);
    try {
      const params = new URLSearchParams({
        q: holding.symbol,
        exchange: holding.exchange,
        limit: "20",
      });
      const response = await fetch(`/api/public/equity-stocks?${params.toString()}`);
      const data = (await response.json()) as CatalogResponse;
      if (!response.ok || data.status !== "OK") {
        throw new Error(data.message || "Lookup failed.");
      }
      const list = data.stocks ?? [];
      const exact = list.find(
        (stock) =>
          stock.symbol.toUpperCase() === holding.symbol.toUpperCase() &&
          stock.exchange === holding.exchange,
      );
      if (!exact) {
        showNotification(
          "error",
          `Could not find ${holding.symbol} (${holding.exchange}) in the current stock catalog.`,
        );
        return;
      }
      handleSelectStock(exact);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (error) {
      showNotification(
        "error",
        error instanceof Error ? error.message : "Failed to load stock details.",
      );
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
            ? {
                ...h,
                qty: newQty,
                avgBuyPrice: newAvg,
                totalInvested: newInvested,
                currentPrice: selectedStock.price,
              }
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
            ? {
                ...h,
                qty: remainingQty,
                totalInvested: remainingInvested,
                currentPrice: selectedStock.price,
              }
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

  return (
    <div className="max-w-7xl mx-auto space-y-5 pb-12 text-slate-100">
      {/* Top Banner HUD */}
      <header className="flex flex-wrap items-center justify-between gap-4 p-5 rounded-2xl bg-[#151a23] border border-[#22283a] shadow-lg">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-400">
            <LineChart className="w-4 h-4" />
            <span>Equity Investments Realm (NSE &amp; BSE Cash Delivery)</span>
          </div>
          <div className="text-xl md:text-2xl font-black text-white flex items-baseline gap-2">
            <span>
              ₹{totalPortfolioWealth.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
            </span>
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

      {/* Portfolio Summary Metrics */}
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
          <span className="text-[11px] text-slate-400 uppercase font-semibold">
            Unrealized Returns
          </span>
          <div
            className={`text-lg font-black font-mono flex items-center gap-1 ${
              totalUnrealizedPnL >= 0 ? "text-emerald-400" : "text-rose-400"
            }`}
          >
            {totalUnrealizedPnL >= 0 ? (
              <ArrowUpRight className="w-4 h-4" />
            ) : (
              <ArrowDownRight className="w-4 h-4" />
            )}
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

      {/* UNIVERSAL SEARCH BAR */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex rounded-xl bg-[#151a23] border border-[#22283a] p-1 text-xs">
            {(["ALL", "NSE", "BSE"] as const).map((exch) => (
              <button
                key={exch}
                type="button"
                onClick={() => setExchangeFilter(exch)}
                className={`px-3 py-1 rounded-lg font-bold transition-all ${
                  exchangeFilter === exch
                    ? "bg-emerald-500 text-slate-950 font-black shadow"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                {exch}
              </button>
            ))}
          </div>

          <div
            className={`text-xs flex items-center gap-2 ${
              catalogStatus === "error" ? "text-rose-400" : "text-slate-400"
            }`}
            role="status"
          >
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

          {/* Server-Ranked Autocomplete Dropdown */}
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
                      Showing top {searchResults.length} of{" "}
                      {searchMeta.matched
